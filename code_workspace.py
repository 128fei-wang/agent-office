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

import difflib
import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import ctypes
from pathlib import Path

import agentdb
import handoff
import project_config

try:
    import local_agents
except Exception:  # local agent detection is optional
    local_agents = None

try:
    # Reuse the platform process-start reader already maintained for
    # session_host. Worker execution still stays on runner.py's own process
    # model; this only gives PID-reuse-safe liveness checks.
    import session_host as _session_host
except Exception:  # pragma: no cover - process identity degrades conservatively
    _session_host = None


class CodeWorkspaceError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400,
                 details=None, stage=""):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details if isinstance(details, dict) else {}
        self.stage = str(stage or "")


PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
DEFAULT_PERMISSION_MODE = "auto-edits"
SETUP_MODES = ("run", "inherit", "skip")
PROJECT_MODES = ("git", "folder")
WORKTREE_MODES = ("new-top-level", "new-child", "reuse", "folder")
READINESS_STATUSES = ("not_configured", "pending", "running", "ready",
                      "failed", "timeout")
DEFAULT_READINESS_TIMEOUT = 30.0
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")
EFFORT_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")
PROVIDER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
CHILD_WORKTREE_DIR = ".agent-office/children"

# Folder projects run in place (no Git worktree). runner.py still owns the
# evidence and gates, so this bootstrap swaps only its diff collector for a
# bounded file-tree snapshot when folder mode is active.
_FOLDER_RUNNER_BOOTSTRAP = r'''
import difflib
import hashlib
import importlib.util
import os
import sys
from pathlib import Path

runner_path = sys.argv[1]
args = sys.argv[2:]
sys.argv = [runner_path] + args
SKIP_DIRS = {".git", ".agent-office", "node_modules", ".venv", "venv",
             "__pycache__"}

def _tree(root):
    base = Path(root).resolve()
    out = {}
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            if name == ".DS_Store":
                continue
            path = Path(dirpath) / name
            try:
                rel = path.relative_to(base).as_posix()
                data = path.read_bytes()
            except OSError:
                continue
            if len(data) <= 2000000:
                out[rel] = ("data", data)
            else:
                out[rel] = ("hash", hashlib.sha256(data).hexdigest(), len(data))
            if len(out) >= 20000:
                return out
    return out

def _text(data):
    try:
        value = data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return None if "\x00" in value else value

baseline = _tree(args[args.index("--worktree") + 1])

def _diff(root, _base_commit):
    current = _tree(root)
    chunks = []
    porcelain = []
    for rel in sorted(set(baseline) | set(current)):
        old = baseline.get(rel)
        new = current.get(rel)
        if old == new:
            continue
        if old is None:
            porcelain.append("?? " + rel)
        elif new is None:
            porcelain.append(" D " + rel)
        else:
            porcelain.append(" M " + rel)
        old_is_text = old is None or old[0] == "data"
        new_is_text = new is None or new[0] == "data"
        if old_is_text and new_is_text:
            old_text = "" if old is None else _text(old[1])
            new_text = "" if new is None else _text(new[1])
            if old_text is not None and new_text is not None:
                chunks.extend(
                    line + "\n" for line in difflib.unified_diff(
                        old_text.splitlines(), new_text.splitlines(),
                        fromfile=("a/" + rel) if old is not None else "/dev/null",
                        tofile=("b/" + rel) if new is not None else "/dev/null",
                        lineterm=""))
                continue
        chunks.append("Binary files a/%s and b/%s differ\n" % (rel, rel))
    return "".join(chunks), "\n".join(porcelain), ""

spec = importlib.util.spec_from_file_location("agent_office_runner", runner_path)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
if hasattr(runner, "collect_diff"):
    runner.collect_diff = _diff
main = getattr(runner, "main", None)
if callable(main):
    result = main(args)
    raise SystemExit(result if isinstance(result, int) else 0)
'''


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


def _flag(value):
    if isinstance(value, bool):
        return value
    return str(value or "").strip().lower() in ("1", "true", "yes", "on")


def _positive_pid(value):
    if isinstance(value, bool):
        return 0
    try:
        number = int(value or 0)
    except (TypeError, ValueError):
        return 0
    return number if number > 0 else 0


def process_start_identity(pid):
    """Return a platform-native process start identity for a live PID."""
    pid = _positive_pid(pid)
    if not pid or _session_host is None:
        return ""
    reader = getattr(_session_host, "_proc_start", None)
    if not callable(reader):
        return ""
    try:
        return str(reader(pid) or "")
    except Exception:
        return ""


def _exited_without_identity(pid, errno_value=0):
    """Detect a zombie/exiting PID that still accepts signal 0."""
    if sys.platform == "darwin" and errno_value == 3:  # ESRCH from libproc
        return True, "pid_exited_unreaped"
    if sys.platform.startswith("linux"):
        try:
            raw = Path("/proc/%d/stat" % pid).read_text(
                encoding="utf-8", errors="replace")
        except FileNotFoundError:
            return True, "pid_gone"
        except OSError:
            return False, ""
        fields = raw.rsplit(")", 1)[-1].split()
        if fields and fields[0] in ("Z", "X", "x"):
            return True, "pid_zombie"
    return False, ""


def pid_liveness(pid, expected_start="", expected_pgid=0):
    """Observe a PID without confusing a reused PID with the original runner.

    ``state`` is one of ``live``, ``exited`` or ``unverifiable``. ``alive``
    reflects whether the *recorded* process is still present; a reused PID is
    reported as exited even though an unrelated process now owns the number.
    """
    pid = _positive_pid(pid)
    expected_start = str(expected_start or "")
    expected_pgid = _positive_pid(expected_pgid)
    result = {
        "pid": pid,
        "pgid": expected_pgid,
        "pidAlive": False,
        "alive": False,
        "verified": False,
        "identityMatches": None,
        "currentPgid": 0,
        "expectedStart": expected_start,
        "observedStart": "",
        "state": "unverifiable",
        "proof": "no_pid",
    }
    if not pid:
        return result
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        result.update({"state": "exited", "proof": "pid_gone", "verified": True})
        return result
    except PermissionError:
        result.update({"pidAlive": True, "proof": "pid_unreadable"})
        return result
    except OSError as exc:
        if getattr(exc, "errno", None) == 3:  # ESRCH
            result.update({"state": "exited", "proof": "pid_gone", "verified": True})
        else:
            result.update({"pidAlive": True, "proof": "pid_unknown"})
        return result

    result["pidAlive"] = True
    identity_errno = 0
    if sys.platform == "darwin" and _session_host is not None:
        try:
            ctypes.set_errno(0)
        except Exception:
            identity_errno = 0
    observed = process_start_identity(pid)
    if sys.platform == "darwin" and _session_host is not None:
        try:
            identity_errno = ctypes.get_errno()
        except Exception:
            identity_errno = 0
    result["observedStart"] = observed
    try:
        result["currentPgid"] = os.getpgid(pid)
    except ProcessLookupError:
        result.update({"pidAlive": False, "state": "exited",
                       "proof": "pid_gone", "verified": True})
        return result
    except OSError:
        pass

    if expected_start:
        if not observed:
            exited, proof = _exited_without_identity(pid, identity_errno)
            if exited:
                result.update({
                    "alive": False,
                    "state": "exited",
                    "proof": proof,
                    "verified": True,
                    "identityMatches": True,
                })
                return result
            result.update({"alive": True, "proof": "pid_identity_unreadable"})
            return result
        if observed != expected_start:
            result.update({
                "state": "exited",
                "proof": "pid_reused",
                "verified": True,
                "identityMatches": False,
            })
            return result
        result["identityMatches"] = True
    if expected_pgid and result["currentPgid"] and \
            result["currentPgid"] != expected_pgid:
        result.update({
            "alive": True,
            "verified": bool(expected_start),
            "state": "live",
            "proof": "process_identity_pgid_mismatch",
        })
        return result
    if not expected_start:
        result.update({
            "alive": True,
            "proof": "pid_identity_missing",
        })
        return result
    result.update({
        "state": "live",
        "proof": "process_identity",
        "alive": True,
        "verified": True,
    })
    return result


def group_liveness(pgid, expected_start=""):
    """Observe a process group, distinguishing a reused pgid from our group."""
    pgid = _positive_pid(pgid)
    expected_start = str(expected_start or "")
    result = {
        "pgid": pgid,
        "alive": False,
        "verified": bool(not pgid),
        "state": "missing",
        "proof": "no_pgid",
        "expectedStart": expected_start,
        "observedStart": "",
    }
    if not pgid:
        return result
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        result.update({"verified": True, "proof": "group_gone"})
        return result
    except PermissionError:
        # On macOS killpg(pgid, 0) returns EPERM for a group whose remaining
        # members are zombies awaiting reaping (verified on this platform).
        # Our runner/agent groups share our UID, so any live member would be
        # signalable; an unpermitted group with the same identity is not a
        # live worker group. Check identity before deciding.
        observed = process_start_identity(pgid) or ""
        result["observedStart"] = observed
        if observed and expected_start:
            if observed == expected_start:
                result.update({"alive": True, "verified": True,
                               "proof": "group_unreadable",
                               "state": "unreadable"})
            else:
                result.update({"alive": False, "verified": True,
                               "proof": "group_pid_reused",
                               "state": "reused"})
            return result
        if observed and not expected_start:
            result.update({"alive": True, "verified": True,
                           "proof": "group_unreadable",
                           "state": "unreadable"})
            return result
        result.update({"verified": True, "state": "exited",
                       "proof": "group_unreadable_gone"})
        return result
    except OSError as exc:
        if getattr(exc, "errno", None) == 3:  # ESRCH
            result.update({"verified": True, "proof": "group_gone"})
        elif getattr(exc, "errno", None) == 1:  # EPERM via generic OSError
            observed = process_start_identity(pgid) or ""
            result["observedStart"] = observed
            if observed and expected_start:
                if observed == expected_start:
                    result.update({"alive": True, "verified": True,
                                   "proof": "group_unreadable",
                                   "state": "unreadable"})
                else:
                    result.update({"alive": False, "verified": True,
                                   "proof": "group_pid_reused",
                                   "state": "reused"})
                return result
            if observed and not expected_start:
                result.update({"alive": True, "verified": True,
                               "proof": "group_unreadable",
                               "state": "unreadable"})
                return result
            result.update({"verified": True, "state": "exited",
                           "proof": "group_unreadable_gone"})
            return result
        else:
            result.update({"alive": True, "proof": "group_unknown",
                           "state": "unreadable"})
        return result

    result["alive"] = True
    result["state"] = "alive"
    if not expected_start:
        result.update({"proof": "group_identity_missing"})
        return result
    observed = process_start_identity(pgid)
    result["observedStart"] = observed
    if not observed:
        # The original group leader may have exited while descendants remain;
        # without identity evidence we refuse to claim ownership.
        result.update({"proof": "group_identity_unreadable"})
        return result
    if observed != expected_start:
        result.update({
            "alive": False,
            "verified": True,
            "state": "reused",
            "proof": "group_pid_reused",
        })
        return result
    result.update({"verified": True, "proof": "process_identity"})
    return result


def agent_spawn_event(conn, runner_run_id, pgid=0):
    """Return the runner-recorded agent start identity for a run."""
    runner_run_id = str(runner_run_id or "")
    if not conn or not runner_run_id:
        return {}
    wanted = _positive_pid(pgid)
    try:
        rows = conn.execute(
            "SELECT payload FROM events WHERE type='run' "
            "AND resource_type='run' AND resource_id=? "
            "ORDER BY created_at DESC, id DESC LIMIT 80",
            (runner_run_id,),
        ).fetchall()
    except Exception:
        return {}
    for row in rows:
        try:
            payload = json.loads(row["payload"] or "{}")
        except (TypeError, ValueError):
            continue
        if not isinstance(payload, dict):
            continue
        if payload.get("event") not in ("agent_spawned", "agent_spawn"):
            continue
        recorded = _positive_pid(payload.get("session_pgid"))
        if wanted and recorded and recorded != wanted:
            continue
        return payload
    return {}


DIFF_SCOPES = ("turn", "uncommitted", "branch", "commit")
DIFF_SCOPE_ALIASES = {
    "turn": "turn",
    "current": "turn",
    "worker": "turn",
    "session": "turn",
    "本轮改动": "turn",
    "uncommitted": "uncommitted",
    "working": "uncommitted",
    "working-tree": "uncommitted",
    "dirty": "uncommitted",
    "未提交": "uncommitted",
    "branch": "branch",
    "base": "branch",
    "分支": "branch",
    "commit": "commit",
    "commits": "commits",
    "log": "commits",
}
COMMIT_SHA_RE = re.compile(r"^[0-9a-fA-F]{7,64}$")
REVIEW_TARGET_TYPES = ("worker", "coordinator")


def _normalize_diff_scope(value):
    raw = str(value or "turn").strip().lower()
    scope = DIFF_SCOPE_ALIASES.get(raw)
    if not scope:
        raise CodeWorkspaceError(
            "scope must be one of: turn, uncommitted, branch, commits, commit",
            "bad_diff_scope", 400)
    return scope


def _safe_commit_sha(value):
    sha = _text(value, 80)
    if not COMMIT_SHA_RE.fullmatch(sha):
        raise CodeWorkspaceError(
            "commit must be a hexadecimal Git commit SHA",
            "bad_commit", 400)
    return sha


def _diff_stats(diff):
    """Return per-file and aggregate stats for a unified diff."""
    files = []
    current = None
    for line in str(diff or "").splitlines():
        if line.startswith("diff --git "):
            current = {"path": "", "additions": 0, "deletions": 0}
            files.append(current)
            rest = line[len("diff --git "):].strip()
            match = re.match(r'^"a/(.*?)" "b/(.*?)"$', rest)
            if not match:
                match = re.match(r"^a/(.+?) b/(.+)$", rest)
            if match:
                current["path"] = match.group(2) or match.group(1)
            elif " b/" in rest:
                current["path"] = rest.split(" b/", 1)[1]
            continue
        if current is None:
            continue
        if line.startswith("+++ "):
            path = line[4:].strip()
            if path.startswith("b/"):
                path = path[2:]
            if path and path != "/dev/null":
                current["path"] = path.strip('"')
            continue
        if line.startswith(("--- ", "@@ ", "index ", "new file ", "deleted file ",
                            "similarity ", "rename ", "Binary files ")):
            continue
        if line.startswith("+"):
            current["additions"] += 1
        elif line.startswith("-"):
            current["deletions"] += 1
    additions = sum(row["additions"] for row in files)
    deletions = sum(row["deletions"] for row in files)
    text = ("%d files changed, +%d -%d" % (len(files), additions, deletions)
            if files else "")
    return {
        "files": files,
        "filesChanged": len(files),
        "additions": additions,
        "deletions": deletions,
        "text": text,
    }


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


def _safe_branch_name(value):
    branch = _text(value, 200)
    if not branch:
        return ""
    if (branch.startswith(("-", "/", ".")) or
            branch.endswith(("/", ".", ".lock")) or ".." in branch or
            "//" in branch or "@{" in branch or branch in ("HEAD", "@") or
            not re.fullmatch(r"[A-Za-z0-9._/-]+", branch) or
            any(part in ("", ".", "..") for part in branch.split("/"))):
        raise CodeWorkspaceError(
            "baseBranch is not a valid Git branch name",
            "bad_base_branch", 400, stage="base_branch")
    return branch


def _validate_model(value):
    model = _text(value, 200)
    if not model:
        return ""
    if not MODEL_RE.fullmatch(model):
        raise CodeWorkspaceError(
            "model must use letters, digits and ._:/@+- only (max 200 chars)",
            "bad_model", 400, stage="agent_options")
    return model


def _validate_provider_id(value):
    provider = _text(value, 80)
    if not provider:
        return ""
    if not PROVIDER_RE.fullmatch(provider):
        raise CodeWorkspaceError(
            "providerId must use letters, digits, dot, underscore or hyphen",
            "bad_provider", 400, stage="agent_options")
    return provider


def _validate_effort(value):
    effort = _text(value, 20).lower()
    if not effort:
        return ""
    if effort not in EFFORT_LEVELS:
        raise CodeWorkspaceError(
            "effort must be one of: " + ", ".join(EFFORT_LEVELS),
            "bad_effort", 400, stage="agent_options")
    return effort


def _validate_project_mode(value, default="git"):
    mode = _text(value, 20).lower()
    if not mode:
        return default
    if mode not in PROJECT_MODES:
        raise CodeWorkspaceError(
            "projectMode must be one of: " + ", ".join(PROJECT_MODES),
            "bad_project_mode", 400, stage="workspace")
    return mode


def _validate_readiness_timeout(value, default=DEFAULT_READINESS_TIMEOUT):
    raw = str(value).strip() if value is not None else ""
    if not raw:
        return float(default)
    try:
        timeout = float(raw)
    except (TypeError, ValueError):
        raise CodeWorkspaceError(
            "readinessTimeout must be a number between 0.1 and 600 seconds",
            "bad_readiness_timeout", 400, stage="readiness")
    if timeout < 0.1 or timeout > 600:
        raise CodeWorkspaceError(
            "readinessTimeout must be between 0.1 and 600 seconds",
            "bad_readiness_timeout", 400, stage="readiness")
    return round(timeout, 3)


def _text_sha256(value):
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()


def _compose_prompt(prompt, feedback="", comments=None, limit=12000):
    """Build a continuation prompt without truncating the new instruction."""
    base = _text(prompt, limit)
    feedback = "" if feedback is None else str(feedback)
    notes = []
    for comment in (comments or [])[:100]:
        if not isinstance(comment, dict):
            continue
        body = str(comment.get("body") or "")
        if not body:
            continue
        start = comment.get("line") if isinstance(comment.get("line"), int) else 0
        end = (comment.get("lineEnd")
               if isinstance(comment.get("lineEnd"), int) else start)
        location = "%s:%s" % (_text(comment.get("file"), 300), start)
        if end and end != start:
            location += "-%s" % end
        note = "- %s (%s): %s" % (
            location, "old" if comment.get("side") == "old" else "new", body)
        line_content = str(comment.get("lineContent") or "")
        if line_content:
            note += "\n  所选代码：\n" + "\n".join(
                "  " + row for row in line_content.splitlines()[:40])
        notes.append(note)
    tail = ""
    if feedback:
        tail += "\n\nReview feedback:\n" + feedback
    if notes:
        tail += "\n\nInline review comments:\n" + "\n".join(notes)
    if not tail:
        return base[:limit]
    # The reviewer's feedback is the new instruction and must remain verbatim.
    # If it exceeds the history budget, expand the prompt rather than drop it.
    if len(tail) >= limit:
        return tail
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
        self._runner_procs = {}
        self.data = self._load()
        self.orphanApprovalsExpired = self.expire_orphan_approvals()

    # ---------------------------------------------------------------- storage

    def _load(self):
        try:
            raw = json.loads(self.file.read_text("utf-8"))
            if isinstance(raw, dict):
                workspaces = raw.get("workspaces")
                runs = raw.get("runs")
                setup_runs = raw.get("setupRuns")
                return {
                    "version": 1,
                    "workspaces": workspaces if isinstance(workspaces, list) else [],
                    "runs": runs if isinstance(runs, list) else [],
                    "setupRuns": setup_runs if isinstance(setup_runs, dict) else {},
                }
        except (OSError, ValueError):
            pass
        return {"version": 1, "workspaces": [], "runs": [], "setupRuns": {}}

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
        env = os.environ.copy()
        # Read-only inspection (git status etc.) must never take Git's
        # optional index lock while a worker inside the worktree is running
        # git add/commit; otherwise the worker fails with index.lock.
        env["GIT_OPTIONAL_LOCKS"] = "0"
        try:
            return subprocess.run(
                ["git", "-C", str(cwd), *args], capture_output=True, text=True,
                timeout=timeout, env=env)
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

    def _folder_root(self, path):
        raw = Path(str(path or "")).expanduser()
        if not raw.is_absolute():
            raise CodeWorkspaceError(
                "project folder path must be absolute", "bad_path", 400,
                stage="workspace")
        if not raw.exists():
            raise CodeWorkspaceError(
                "project folder does not exist", "bad_path", 404,
                stage="workspace")
        if not raw.is_dir():
            raise CodeWorkspaceError(
                "project folder path must be a directory", "bad_path", 400,
                stage="workspace")
        resolved = raw.resolve()
        if not os.access(resolved, os.R_OK | os.X_OK):
            raise CodeWorkspaceError(
                "project folder is not readable", "folder_unreadable", 403,
                stage="workspace")
        if not os.access(resolved, os.W_OK):
            raise CodeWorkspaceError(
                "project folder is not writable", "folder_not_writable", 403,
                stage="workspace")
        return resolved

    def _resolve_base(self, repo, base):
        ref = _safe_ref(base) or "HEAD"
        result = self._git(repo, "rev-parse", "--verify", ref + "^{commit}")
        if result.returncode != 0:
            raise CodeWorkspaceError("base ref not found: " + ref, "bad_base", 409)
        return result.stdout.strip()

    def _resolve_base_branch(self, repo, branch):
        branch = _safe_branch_name(branch)
        if not branch:
            return "", ""
        checked = self._git(repo, "check-ref-format", "--branch", branch)
        if checked.returncode != 0:
            raise CodeWorkspaceError(
                "baseBranch is not a valid Git branch name",
                "bad_base_branch", 400, stage="base_branch")
        if branch.startswith("refs/heads/"):
            candidates = [(branch, branch[len("refs/heads/"):])]
        elif branch.startswith("refs/remotes/"):
            candidates = [(branch, branch[len("refs/remotes/"):])]
        else:
            candidates = [
                ("refs/heads/" + branch, branch),
                ("refs/remotes/" + branch, branch),
            ]
        for ref, canonical in candidates:
            resolved = self._git(
                repo, "rev-parse", "--verify", ref + "^{commit}")
            if resolved.returncode == 0 and resolved.stdout.strip():
                return resolved.stdout.strip(), canonical
        raise CodeWorkspaceError(
            "baseBranch not found: " + branch,
            "base_branch_not_found", 404, stage="base_branch")

    def _worktree_entries(self, repo):
        listed = self._git(repo, "worktree", "list", "--porcelain")
        if listed.returncode != 0:
            raise CodeWorkspaceError(
                "could not list worktrees: " +
                (listed.stderr or listed.stdout or "git worktree failed")[:300],
                "worktree_list_failed", 500, stage="worktree")
        entries = []
        current = {}
        lines = listed.stdout.splitlines() + [""]
        for line in lines:
            if not line.strip():
                if current.get("path"):
                    raw_path = Path(current["path"]).expanduser()
                    try:
                        resolved = raw_path.resolve()
                    except OSError:
                        resolved = raw_path
                    branch_ref = current.get("branch") or ""
                    branch = branch_ref[len("refs/heads/"):] \
                        if branch_ref.startswith("refs/heads/") else ""
                    entries.append({
                        "path": resolved,
                        "branchRef": branch_ref,
                        "branch": branch,
                        "detached": bool(current.get("detached")),
                    })
                current = {}
                continue
            if line.startswith("worktree "):
                current["path"] = line[len("worktree "):].strip()
            elif line.startswith("branch "):
                current["branch"] = line[len("branch "):].strip()
            elif line.strip() == "detached":
                current["detached"] = True
        return entries

    def _find_worktree_for_branch(self, repo, branch):
        wanted = _text(branch, 200)
        if wanted.startswith("refs/heads/"):
            wanted = wanted[len("refs/heads/"):]
        if not wanted:
            return None
        return next((entry for entry in self._worktree_entries(repo)
                     if entry.get("branch") == wanted), None)

    def _validate_existing_worktree(self, repo, raw_path):
        if not _text(raw_path, 500):
            raise CodeWorkspaceError(
                "worktree path is required for reuse",
                "worktree_not_found", 404, stage="worktree_reuse")
        path = Path(str(raw_path)).expanduser()
        if not path.is_absolute():
            raise CodeWorkspaceError(
                "worktree path must be absolute",
                "bad_worktree", 400, stage="worktree_reuse")
        try:
            path = path.resolve()
        except OSError:
            pass
        if path == repo.resolve():
            raise CodeWorkspaceError(
                "cannot reuse the main repository working tree as a worker worktree",
                "worktree_is_main", 409, stage="worktree_reuse")
        if not path.is_dir():
            raise CodeWorkspaceError(
                "worktree does not exist: " + str(path),
                "worktree_not_found", 404, stage="worktree_reuse")
        listed = next((entry for entry in self._worktree_entries(repo)
                       if entry.get("path") == path), None)
        if not listed:
            raise CodeWorkspaceError(
                "path is not a registered Git worktree of this repository",
                "worktree_not_registered", 409, stage="worktree_reuse")
        top = self._git(path, "rev-parse", "--show-toplevel")
        if top.returncode != 0 or not top.stdout.strip() or \
                Path(top.stdout.strip()).resolve() != path:
            raise CodeWorkspaceError(
                "worktree is not a valid Git working tree",
                "worktree_invalid", 409, stage="worktree_reuse")
        branch = self._git(path, "symbolic-ref", "--short", "-q", "HEAD")
        return path, (branch.stdout.strip() if branch.returncode == 0 else "")

    def _active_run_for_worktree(self, worktree):
        wanted = Path(str(worktree)).resolve()
        for row in self.data["runs"]:
            if row.get("status") not in ("starting", "running", "queued"):
                continue
            candidate = row.get("worktree") or ""
            if not candidate:
                continue
            try:
                if Path(candidate).resolve() == wanted:
                    return row
            except OSError:
                continue
        return None

    def _previous_run_for_worktree(self, worktree):
        wanted = Path(str(worktree)).resolve()
        for row in reversed(self.data["runs"]):
            candidate = row.get("worktree") or ""
            if not candidate:
                continue
            try:
                if Path(candidate).resolve() == wanted:
                    return row
            except OSError:
                continue
        return None

    def _ensure_parent_child_exclude(self, parent_worktree):
        """Ignore the nested child-worktree namespace inside the parent.

        A linked worktree created under the parent directory would otherwise
        show up as untracked content in the parent's diff. The exclude lives
        in Git's common metadata (never tracked) and only mentions the
        Agent Office namespace.
        """
        common = self._git(
            parent_worktree, "rev-parse", "--path-format=absolute",
            "--git-common-dir")
        if common.returncode != 0 or not common.stdout.strip():
            common = self._git(parent_worktree, "rev-parse", "--git-common-dir")
        if common.returncode != 0 or not common.stdout.strip():
            raise CodeWorkspaceError(
                "could not resolve parent worktree Git metadata",
                "worktree_child_failed", 500, stage="worktree_child")
        common_dir = Path(common.stdout.strip()).expanduser()
        if not common_dir.is_absolute():
            common_dir = (Path(parent_worktree) / common_dir).resolve()
        exclude = common_dir / "info" / "exclude"
        try:
            exclude.parent.mkdir(parents=True, exist_ok=True)
            existing = exclude.read_text("utf-8") if exclude.exists() else ""
            lines = [line.strip() for line in existing.splitlines()]
            if ".agent-office/" not in lines:
                suffix = "" if not existing or existing.endswith("\n") else "\n"
                exclude.write_text(
                    existing + suffix + ".agent-office/\n", encoding="utf-8")
        except OSError as exc:
            raise CodeWorkspaceError(
                "could not prepare nested worktree exclude: " + str(exc)[:200],
                "worktree_child_failed", 500, stage="worktree_child")

    def _runtime_options(self, agent_cmd, model, effort, executor,
                         provider_id="", provider_switch=False, strict=False,
                         permission_mode=DEFAULT_PERMISSION_MODE,
                         role="worker"):
        model = _validate_model(model)
        effort = _validate_effort(effort)
        provider_id = _validate_provider_id(provider_id)
        configure = (
            getattr(local_agents, "configure_agent_command", None)
            if local_agents else None)
        apply = (
            getattr(local_agents, "apply_model_effort", None)
            if local_agents else None)
        if callable(configure):
            try:
                result = configure(
                    agent_cmd, provider_id=provider_id, model=model,
                    effort=effort, permission_mode=permission_mode,
                    executor=executor, role=role, strict=bool(strict),
                    provider_switch=bool(provider_switch))
            except ValueError as exc:
                message = str(exc)
                lowered = message.lower()
                if ("has no built-in local agent command" in lowered or
                        "cannot be switched on a custom" in lowered or
                        (provider_switch and "provider" in lowered and
                         "model" not in lowered and
                         "effort" not in lowered)):
                    code = ("provider_switch_unsupported"
                            if provider_switch else "provider_unsupported")
                elif "model" in lowered or "effort" in lowered:
                    code = ("model_effort_unsupported"
                            if provider_switch else
                            ("bad_model" if "model" in lowered
                             else "bad_effort"))
                else:
                    code = "agent_options_unsupported"
                raise CodeWorkspaceError(
                    message, code, 400, stage="agent_options")
            command = str(result.pop("command", agent_cmd))
            result["model"] = model
            result["effort"] = effort
            result["providerId"] = provider_id
            return command, result
        if callable(apply):
            try:
                result = apply(agent_cmd, model=model, effort=effort,
                               executor=executor)
            except ValueError as exc:
                code = "bad_model" if "model" in str(exc).lower() else "bad_effort"
                raise CodeWorkspaceError(
                    str(exc), code, 400, stage="agent_options")
            command = str(result.pop("command", agent_cmd))
            result["model"] = model
            result["effort"] = effort
            result["providerId"] = provider_id
            return command, result
        return agent_cmd, {
            "supported": False,
            "providerId": provider_id,
            "providerApplied": False,
            "selectionDelivery": "env",
            "model": model,
            "effort": effort,
            "modelApplied": False,
            "effortApplied": False,
            "ignored": {key: value for key, value in (
                ("model", model), ("effort", effort)) if value},
            "reason": ("local agent helper is unavailable; runtime options "
                       "were not applied") if (model or effort) else "",
        }

    def _run_setup_command(self, command, worktree, env, log_path, timeout):
        started_at = _now()
        log_path.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.Popen(
            ["/bin/sh", "-c", command], cwd=str(worktree), env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            start_new_session=True)
        timed_out = False
        try:
            raw, _ = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                try:
                    proc.kill()
                except OSError:
                    pass
            raw, _ = proc.communicate()
        output = (raw or b"").decode("utf-8", "replace")
        try:
            log_path.write_text(output, encoding="utf-8")
        except OSError:
            pass
        exit_code = None if timed_out else proc.returncode
        return {
            "exitCode": exit_code,
            "timedOut": timed_out,
            "output": output,
            "log": str(log_path),
            "startedAt": started_at,
            "endedAt": _now(),
        }

    def _setup_failure(self, marker, message="", status=502):
        output = _text(marker.get("output"), 20000)
        exit_code = marker.get("exitCode")
        timed_out = bool(marker.get("timedOut"))
        if not message:
            if timed_out:
                message = "worktree setup hook timed out"
            elif exit_code not in (None, 0):
                tail = " ".join(output.strip().splitlines()[-3:])[-400:]
                message = "worktree setup hook failed (exit %s)" % exit_code
                if tail:
                    message += ": " + tail
            else:
                message = marker.get("error") or "worktree setup hook failed"
        details = {
            "codeRunId": _text(marker.get("runId"), 80),
            "projectMode": _text(marker.get("projectMode"), 20) or "git",
            "worktreeMode": _text(marker.get("worktreeMode"), 40) or
                            "new-top-level",
            "worktree": _text(marker.get("worktree"), 500),
            "branch": _text(marker.get("branch"), 200),
            "baseBranch": _text(marker.get("baseBranch"), 200),
            "setupKey": _text(marker.get("key"), 160),
            "setupCommand": _text(marker.get("command"), 4000),
            "setupMode": "run",
            "setupStatus": "failed",
            "setupExecuted": bool(marker.get("executed")),
            "setupReused": False,
            "setupExitCode": exit_code,
            "setupOutput": output,
            "setupError": _text(message, 2000),
            "setupLog": _text(marker.get("log"), 500),
        }
        return CodeWorkspaceError(
            message, "setup_failed", status, details=details,
            stage="worktree_setup")

    def _readiness_failure(self, run, message="", status=502):
        readiness_status = _text(run.get("readinessStatus"), 40) or "failed"
        timed_out = readiness_status == "timeout"
        output = _text(run.get("readinessOutput"), 20000)
        exit_code = run.get("readinessExitCode")
        if not message:
            if timed_out:
                message = (
                    "readiness probe timed out after %ss" %
                    (run.get("readinessTimeout") or DEFAULT_READINESS_TIMEOUT))
            else:
                tail = " ".join(output.strip().splitlines()[-3:])[-400:]
                message = (
                    "readiness probe failed (exit %s)" % exit_code
                    if exit_code not in (None, 0) else
                    (run.get("readinessError") or "readiness probe failed"))
                if tail:
                    message += ": " + tail
        details = {
            "codeRunId": _text(run.get("id"), 80),
            "projectMode": _text(run.get("projectMode"), 20) or "git",
            "worktree": _text(run.get("worktree"), 500),
            "worktreeMode": _text(run.get("worktreeMode"), 40) or "new-top-level",
            "branch": _text(run.get("branch"), 200),
            "readinessCommand": _text(run.get("readinessCommand"), 4000),
            "readinessTimeout": run.get("readinessTimeout") or
                                DEFAULT_READINESS_TIMEOUT,
            "readinessStatus": readiness_status,
            "readinessReady": False,
            "readinessProbed": True,
            "readinessExitCode": exit_code,
            "readinessOutput": output,
            "readinessError": _text(message, 2000),
            "readinessLog": _text(run.get("readinessLog"), 500),
            "readinessStartedAt": _text(run.get("readinessStartedAt"), 80),
            "readinessEndedAt": _text(run.get("readinessEndedAt"), 80),
        }
        return CodeWorkspaceError(
            message,
            "readiness_timeout" if timed_out else "readiness_failed",
            status, details=details, stage="readiness")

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

    def add_workspace(self, path, name="", project_mode="", mode="",
                      projectMode=""):
        project_mode = _validate_project_mode(
            project_mode or projectMode or mode)
        repo = (self._folder_root(path) if project_mode == "folder"
                else self._repo_toplevel(path))
        with self.lock:
            for row in self.data["workspaces"]:
                if (Path(row.get("path") or "").resolve() == repo and
                        (row.get("projectMode") or "git") == project_mode):
                    return self._public_workspace(
                        row,
                        sum(1 for r in self.data["runs"] if r.get("workspaceId") == row["id"]),
                        max((r.get("createdAt") or "" for r in self.data["runs"]
                             if r.get("workspaceId") == row["id"]), default=""))
            branch = ""
            remote = []
            if project_mode == "git":
                branch = self._git(
                    repo, "symbolic-ref", "--short", "-q", "HEAD").stdout.strip()
                remote = self._git(repo, "remote").stdout.splitlines()
            row = {
                "id": "ws-" + uuid.uuid4().hex[:10],
                "projectMode": project_mode,
                "name": _text(name, 80) or repo.name or (
                    "Project" if project_mode == "folder" else "Repository"),
                "path": str(repo),
                "base": (branch or "HEAD") if project_mode == "git" else "",
                "remote": (remote[0] if remote else "origin")
                          if project_mode == "git" else "",
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            self.data["workspaces"].append(row)
            self._save()
            return self._public_workspace(row, 0, "")

    def _public_workspace(self, row, run_count=0, last_run_at=""):
        project_mode = (
            row.get("projectMode")
            if row.get("projectMode") in PROJECT_MODES else "git")
        return {
            "id": row.get("id"),
            "name": row.get("name"),
            "path": row.get("path"),
            "projectMode": project_mode,
            "worktreeRequired": project_mode == "git",
            "worktreeSupported": project_mode == "git",
            "base": (row.get("base") if row.get("base") is not None else
                     ("HEAD" if project_mode == "git" else "")),
            "remote": (row.get("remote") if row.get("remote") is not None else
                       ("origin" if project_mode == "git" else "")),
            "createdAt": row.get("createdAt"),
            "updatedAt": row.get("updatedAt"),
            "runCount": run_count,
            "lastRunAt": last_run_at or "",
        }

    # ------------------------------------------------------------------ runs

    def list_runs(self, workspace_id="", reconcile=True):
        with self.lock:
            changed = False
            if reconcile:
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
        model = _validate_model(body.get("model"))
        effort = _validate_effort(body.get("effort"))
        try:
            handoff_budget = handoff.normalize_budget(
                body.get("handoffTokenBudget"), handoff.DEFAULT_TOKEN_BUDGET)
        except ValueError as exc:
            raise CodeWorkspaceError(
                str(exc), "bad_handoff_budget", 400, stage="agent_options")
        readiness_command_explicit = (
            "readinessCommand" in body or "readyCommand" in body)
        readiness_command = _text(
            body.get("readinessCommand") or body.get("readyCommand"), 4000)
        readiness_timeout_explicit = (
            "readinessTimeout" in body or "readyTimeout" in body)
        readiness_timeout = _validate_readiness_timeout(
            body.get("readinessTimeout", body.get("readyTimeout")))
        need_setup = False
        setup_run_key = ""
        setup_log_path = None
        readiness_log_path = None
        setup_timeout = 300
        setup_key = ""
        setup_command = ""
        setup_mode = "run"
        setup_reused = False
        setup_reused_from = ""
        runtime = {}
        env = {}
        worktree = None
        repo = None
        project_mode = "git"
        run = None
        with self.lock:
            workspace = self._find_workspace(workspace_id)
            if not workspace:
                raise CodeWorkspaceError("workspace not found", "not_found", 404)
            project_mode = (
                workspace.get("projectMode")
                if workspace.get("projectMode") in PROJECT_MODES else "git")
            repo = Path(workspace["path"])
            if not repo.is_dir():
                raise CodeWorkspaceError(
                    "workspace directory is missing", "bad_path", 409)
            loaded_config = project_config.load_project_config(repo)
            if loaded_config.get("errors"):
                errors = list(loaded_config.get("errors") or [])
                first_message = (
                    errors[0].get("message")
                    if isinstance(errors[0], dict) else str(errors[0]))
                raise CodeWorkspaceError(
                    "invalid %s: %s" % (
                        project_config.PROJECT_CONFIG_FILENAME,
                        first_message),
                    "project_config_invalid", 400,
                    details={"errors": errors},
                    stage="project_config")
            project_settings = loaded_config.get("config") or {}
            project_defaults = project_config.config_defaults_for_run(
                project_settings, body)
            run_command = _text(
                body.get("runCommand")
                if "runCommand" in body else
                project_defaults.get("runCommand"), 4000)
            save_policy_raw = (
                body.get("savePolicy")
                if "savePolicy" in body else
                project_defaults.get("savePolicy"))
            save_policy = _text(save_policy_raw, 20).lower() or "manual"
            if save_policy not in project_config.SAVE_POLICIES:
                raise CodeWorkspaceError(
                    "savePolicy must be one of: " +
                    ", ".join(project_config.SAVE_POLICIES),
                    "bad_save_policy", 400, stage="project_config")
            executor = "native" if str(body.get("executor") or "") == "native" else "cli"
            provider_id = _validate_provider_id(
                body.get("providerId") or body.get("provider") or "nvidia") \
                or "nvidia"
            previous_provider_id = _validate_provider_id(
                body.get("previousProviderId"))
            provider_switch = bool(body.get("providerSwitched")) or bool(
                previous_provider_id and previous_provider_id != provider_id)
            agent_cmd = _text(body.get("agentCmd"), 4000)
            if (not provider_switch and executor == "cli" and local_agents and
                    agent_cmd):
                inspect = getattr(local_agents, "agent_kind", None)
                resolve_provider = getattr(
                    local_agents, "provider_agent_id", None)
                if callable(inspect) and callable(resolve_provider):
                    current_kind = inspect(agent_cmd)
                    target_kind = resolve_provider(provider_id)
                    provider_switch = bool(
                        current_kind and target_kind and
                        current_kind != target_kind)
            if executor == "native":
                native = Path(__file__).resolve().parent / "native_coder.py"
                if not native.is_file():
                    raise CodeWorkspaceError("native coder is not installed", "native_missing", 503)
                agent_cmd = "%s %s --provider %s" % (
                    shlex.quote(sys.executable), shlex.quote(str(native)),
                    shlex.quote(provider_id))
            elif not agent_cmd:
                raise CodeWorkspaceError("agent command is required", "agent_missing", 400)
            explicit_runtime = any(
                key in body for key in (
                    "providerId", "provider", "model", "effort",
                    "previousProviderId", "providerSwitched"))
            agent_cmd, runtime = self._runtime_options(
                agent_cmd, model, effort, executor,
                provider_id=provider_id,
                provider_switch=provider_switch,
                strict=bool(provider_switch or explicit_runtime),
                permission_mode=permission_mode)
            if executor == "cli" and local_agents:
                support = getattr(local_agents, "permission_support", None)
                if callable(support):
                    check = support(agent_cmd, permission_mode)
                    if check.get("known") and not check.get("supported"):
                        modes = check.get("permissionModes") or []
                        raise CodeWorkspaceError(
                            "%s does not support permissionMode '%s'; "
                            "supported modes: %s" % (
                                check.get("agent") or "agent",
                                permission_mode,
                                ", ".join(modes) if modes else "(none)"),
                            "permission_mode_unsupported", 409,
                            details={
                                "agent": check.get("agent") or "",
                                "permissionMode": permission_mode,
                                "permissionModes": modes,
                            },
                            stage="agent_options")
                rewrite = getattr(local_agents, "permission_command", None)
                if callable(rewrite):
                    agent_cmd = rewrite(agent_cmd, permission_mode)
            ignored = runtime.get("ignored")
            if not isinstance(ignored, dict):
                ignored = {}
            if body.get("preservePrompt"):
                prompt = str(body.get("prompt") or "")
            else:
                prompt = _text(body.get("prompt"), 12000)
            if "testCommand" in body:
                test_command = _text(body.get("testCommand"), 600)
            else:
                test_command = _text(
                    project_defaults.get("testCommand"), 600)
            permission = "auto" if str(body.get("permission") or "") == "auto" else "review"
            allow_empty_diff = bool(body.get("allowEmptyDiff"))
            timeout = body.get("timeout")
            try:
                timeout = max(30, min(3600, float(timeout or 2400)))
            except (TypeError, ValueError):
                timeout = 2400
            explicit_base_branch = (
                "baseBranch" in body or "base_branch" in body)
            base_branch = _safe_branch_name(
                body.get("baseBranch") or body.get("base_branch"))
            configured_base_branch = _safe_branch_name(
                project_defaults.get("baseBranch"))
            if "setupCommand" in body:
                setup_command = _text(body.get("setupCommand"), 4000)
            else:
                setup_command = _text(
                    project_defaults.get("setupCommand"), 4000)
            if "setupMode" in body or "setup" in body:
                setup_mode = (_text(
                    body.get("setupMode") if "setupMode" in body
                    else body.get("setup"), 20).lower() or "run")
            else:
                setup_mode = (
                    _text(project_defaults.get("setupMode"), 20).lower() or
                    "run")
            if setup_mode not in SETUP_MODES:
                raise CodeWorkspaceError(
                    "setupMode must be one of: " + ", ".join(SETUP_MODES),
                    "bad_setup_mode", 400, stage="worktree_setup")
            if not readiness_command_explicit:
                readiness_command = _text(
                    project_defaults.get("readinessCommand"), 4000)
            if not readiness_timeout_explicit and \
                    "readinessTimeout" in project_defaults:
                readiness_timeout = _validate_readiness_timeout(
                    project_defaults.get("readinessTimeout"))
            if "allowedPaths" in body:
                allowed_paths = (
                    list(body.get("allowedPaths"))
                    if isinstance(body.get("allowedPaths"), list) else [])
            elif "expectedPaths" in body:
                allowed_paths = []
            else:
                allowed_paths = list(
                    project_defaults.get("allowedPaths") or [])
            try:
                setup_timeout = max(1, min(1800, float(
                    body.get("setupTimeout") or 300)))
            except (TypeError, ValueError):
                setup_timeout = 300
            requested_worktree_mode = _text(
                body.get("worktreeMode") or body.get("placement"), 40).lower()
            if requested_worktree_mode and \
                    requested_worktree_mode not in WORKTREE_MODES:
                raise CodeWorkspaceError(
                    "worktreeMode must be one of: " + ", ".join(WORKTREE_MODES),
                    "bad_worktree_mode", 400, stage="worktree")
            if project_mode != "folder" and \
                    requested_worktree_mode == "folder":
                raise CodeWorkspaceError(
                    "worktreeMode folder requires a folder project",
                    "bad_worktree_mode", 409, stage="worktree")
            requested_worktree = _text(
                body.get("worktree") or body.get("worktreePath") or
                body.get("reuseWorktreePath"), 500)
            reuse_branch = _text(body.get("branch"), 200)
            reuse_from_code_run_id = _text(
                body.get("reuseFromCodeRunId"), 80)
            reuse_requested = bool(
                body.get("reuseWorktree") or requested_worktree or reuse_branch or
                reuse_from_code_run_id) or requested_worktree_mode == "reuse"
            parent_worktree_raw = _text(body.get("parentWorktree"), 500)
            parent_code_run_id = _text(body.get("parentCodeRunId"), 80)
            child_requested = bool(
                requested_worktree_mode == "new-child" or parent_worktree_raw or
                (parent_code_run_id and not reuse_requested))
            if reuse_requested and child_requested:
                raise CodeWorkspaceError(
                    "worktree reuse and child placement are mutually exclusive",
                    "bad_placement", 400, stage="worktree")
            if project_mode == "folder":
                folder_conflict = (
                    (requested_worktree_mode and
                     requested_worktree_mode != "folder") or
                    bool(base_branch or requested_worktree or reuse_branch or
                         reuse_from_code_run_id or parent_worktree_raw or
                         parent_code_run_id or
                         body.get("reuseWorktree") or body.get("base")))
                if folder_conflict:
                    raise CodeWorkspaceError(
                        "folder projects run in place and cannot use Git "
                        "worktrees, branches or base commits",
                        "folder_no_worktree", 409, stage="worktree")
            if (not explicit_base_branch and configured_base_branch and
                    project_mode != "folder" and not reuse_requested):
                base_branch = configured_base_branch
            run_key = "cr-" + uuid.uuid4().hex[:10]
            setup_key = _text(body.get("setupKey"), 160) or run_key
            setup_sha = _text_sha256(setup_command)
            marker = None
            if setup_command and setup_mode != "skip":
                marker = self.data.setdefault("setupRuns", {}).get(setup_key)
                if isinstance(marker, dict):
                    if (_text(marker.get("commandSha"), 64) and
                            marker.get("commandSha") != setup_sha):
                        raise CodeWorkspaceError(
                            "setupCommand differs for existing setupKey: " +
                            setup_key,
                            "setup_command_mismatch", 409,
                            details={
                                "setupKey": setup_key,
                                "setupCommand": _text(marker.get("command"), 4000),
                                "setupStatus": marker.get("status") or "failed",
                                "setupError": "setupCommand differs from the first execution",
                            },
                            stage="worktree_setup")
                    if marker.get("status") == "failed":
                        raise self._setup_failure(marker)
                    if marker.get("status") == "running":
                        if int(marker.get("ownerPid") or 0) != os.getpid():
                            marker["status"] = "failed"
                            marker["error"] = (
                                "worktree setup was interrupted before completion")
                            marker["endedAt"] = _now()
                            self._save()
                            raise self._setup_failure(marker)
                        raise CodeWorkspaceError(
                            "worktree setup is already running for setupKey: " +
                            setup_key,
                            "setup_in_progress", 409,
                            details={
                                "setupKey": setup_key,
                                "setupStatus": "running",
                                "setupCommand": setup_command,
                            },
                            stage="worktree_setup")
                    if marker.get("status") == "succeeded":
                        setup_reused = True
                        setup_reused_from = _text(marker.get("runId"), 80)
            setup_status = (
                "skipped" if setup_mode == "skip" else
                ("not_configured" if not setup_command else
                 ("succeeded" if setup_reused else "pending")))

            base_commit = ""
            branch = "ao/" + run_key
            worktree_reused = False
            worktree_created = False
            worktree_mode = "new-top-level"
            parent_worktree = ""
            log_path = self.root / "logs" / (run_key + ".log")
            agent_log = self.root / "logs" / (run_key + "-agent.log")
            setup_log_path = self.root / "logs" / (run_key + "-setup.log")
            readiness_log_path = (
                self.root / "logs" / (run_key + "-readiness.log"))
            log_path.parent.mkdir(parents=True, exist_ok=True)

            if project_mode == "folder":
                worktree_mode = "folder"
                worktree = repo.resolve()
                branch = ""
                base_commit = ""
            elif reuse_requested:
                worktree_mode = "reuse"
                if base_branch:
                    raise CodeWorkspaceError(
                        "baseBranch cannot be combined with worktree reuse",
                        "bad_placement", 400, stage="worktree_reuse")
                selected_path = requested_worktree
                if not selected_path and reuse_from_code_run_id:
                    previous = self._find_run(reuse_from_code_run_id)
                    if previous:
                        selected_path = previous.get("worktree") or ""
                    else:
                        raise CodeWorkspaceError(
                            "reuseFromCodeRunId not found: " +
                            reuse_from_code_run_id,
                            "worktree_not_found", 404, stage="worktree_reuse")
                create_on_existing_branch = False
                if not selected_path and reuse_branch:
                    found = self._find_worktree_for_branch(repo, reuse_branch)
                    if found:
                        selected_path = str(found["path"])
                    else:
                        try:
                            branch_commit, canonical = self._resolve_base_branch(
                                repo, reuse_branch)
                        except CodeWorkspaceError as exc:
                            if exc.code == "base_branch_not_found":
                                raise CodeWorkspaceError(
                                    "reuse branch not found: " + reuse_branch,
                                    "worktree_branch_not_found", 404,
                                    stage="worktree_reuse")
                            raise
                        reuse_branch = canonical
                        base_commit = branch_commit
                        create_on_existing_branch = True
                if selected_path:
                    wt_path, wt_branch = self._validate_existing_worktree(
                        repo, selected_path)
                    active = self._active_run_for_worktree(wt_path)
                    if active:
                        raise CodeWorkspaceError(
                            "worktree is already used by active run: " +
                            str(active.get("id") or ""),
                            "worktree_busy", 409, stage="worktree_reuse")
                    worktree = wt_path
                    branch = wt_branch
                    worktree_reused = True
                    if body.get("base"):
                        base_commit = self._resolve_base(repo, body.get("base"))
                    else:
                        previous = self._previous_run_for_worktree(wt_path)
                        previous_base = str(
                            (previous or {}).get("baseCommit") or "").strip()
                        if previous_base:
                            base_commit = previous_base
                        else:
                            head = self._git(wt_path, "rev-parse", "HEAD")
                            if head.returncode != 0 or not head.stdout.strip():
                                raise CodeWorkspaceError(
                                    "could not resolve reused worktree HEAD",
                                    "worktree_invalid", 409,
                                    stage="worktree_reuse")
                            base_commit = head.stdout.strip()
                    if setup_command and setup_mode != "skip" and not setup_reused:
                        setup_status = "reused_worktree"
                elif create_on_existing_branch:
                    worktree_mode = "new-top-level"
                    worktree = self.root / "worktrees" / run_key
                    worktree.parent.mkdir(parents=True, exist_ok=True)
                    created = self._git(
                        repo, "worktree", "add", str(worktree),
                        reuse_branch, timeout=60)
                    if created.returncode != 0:
                        raise CodeWorkspaceError(
                            "could not create worktree on branch " +
                            reuse_branch + ": " +
                            (created.stderr or created.stdout or
                             "git worktree failed")[:400],
                            "worktree_failed", 409, stage="worktree_create")
                    worktree_created = True
                    branch = reuse_branch
                else:
                    raise CodeWorkspaceError(
                        "could not resolve an existing worktree or branch",
                        "worktree_not_found", 404, stage="worktree_reuse")
            elif child_requested:
                worktree_mode = "new-child"
                if parent_worktree_raw:
                    try:
                        parent_path, _ = self._validate_existing_worktree(
                            repo, parent_worktree_raw)
                    except CodeWorkspaceError as exc:
                        raise CodeWorkspaceError(
                            "parent worktree is unavailable: " + str(exc)[:300],
                            "parent_worktree_missing", 409,
                            stage="worktree_child")
                    parent_worktree = str(parent_path)
                elif parent_code_run_id:
                    parent_run = self._find_run(parent_code_run_id)
                    if not parent_run:
                        raise CodeWorkspaceError(
                            "parent code run not found: " + parent_code_run_id,
                            "parent_not_found", 404, stage="worktree_child")
                    try:
                        parent_path, _ = self._validate_existing_worktree(
                            repo, parent_run.get("worktree") or "")
                    except CodeWorkspaceError as exc:
                        raise CodeWorkspaceError(
                            "parent worktree is unavailable: " + str(exc)[:300],
                            "parent_worktree_missing", 409,
                            stage="worktree_child")
                    parent_worktree = str(parent_path)
                else:
                    raise CodeWorkspaceError(
                        "new-child requires parentWorktree or parentCodeRunId",
                        "parent_required", 400, stage="worktree_child")
                self._ensure_parent_child_exclude(parent_path)
                worktree = parent_path / CHILD_WORKTREE_DIR / run_key
                branch = "ao/" + run_key
                if body.get("base"):
                    base_commit = self._resolve_base(repo, body.get("base"))
                else:
                    if parent_code_run_id:
                        try:
                            snapshot = self.snapshot(parent_code_run_id)
                            base_commit = str(
                                snapshot.get("checkpointCommit") or "")
                        except CodeWorkspaceError as exc:
                            if exc.code != "no_changes":
                                raise CodeWorkspaceError(
                                    "could not snapshot parent worktree: " +
                                    str(exc)[:300],
                                    "worktree_child_failed", 409,
                                    stage="worktree_child")
                    if not base_commit:
                        head = self._git(parent_path, "rev-parse", "HEAD")
                        if head.returncode != 0 or not head.stdout.strip():
                            raise CodeWorkspaceError(
                                "could not resolve parent worktree HEAD",
                                "worktree_child_failed", 409,
                                stage="worktree_child")
                        base_commit = head.stdout.strip()
                worktree.parent.mkdir(parents=True, exist_ok=True)
                created = self._git(
                    repo, "worktree", "add", "-b", branch, str(worktree),
                    base_commit, timeout=60)
                if created.returncode != 0:
                    raise CodeWorkspaceError(
                        "could not create child worktree: " +
                        (created.stderr or created.stdout or
                         "git worktree failed")[:400],
                        "worktree_failed", 409, stage="worktree_child")
                worktree_created = True
            else:
                if base_branch:
                    base_commit, base_branch = self._resolve_base_branch(
                        repo, base_branch)
                elif body.get("base"):
                    base_commit = self._resolve_base(repo, body.get("base"))
                else:
                    base_commit = self._resolve_base(repo, "HEAD")
                worktree = self.root / "worktrees" / run_key
                worktree.parent.mkdir(parents=True, exist_ok=True)
                created = self._git(
                    repo, "worktree", "add", "-b", branch, str(worktree),
                    base_commit, timeout=60)
                if created.returncode != 0:
                    raise CodeWorkspaceError(
                        "could not create worktree: " +
                        (created.stderr or created.stdout or
                         "git worktree failed")[:400],
                        "worktree_failed", 409, stage="worktree_create")
                worktree_created = True
            include_applied = bool(
                worktree_created and project_mode != "folder")
            include_summary = project_config.summarize_worktree_include(
                {"copied": [], "skipped": [], "count": 0})
            include_error = ""
            if include_applied:
                try:
                    include_result = project_config.copy_worktree_includes(
                        repo, worktree,
                        patterns=list(
                            project_settings.get("worktreeInclude") or []))
                    include_summary = (
                        project_config.summarize_worktree_include(
                            include_result))
                except project_config.ProjectConfigError as exc:
                    include_applied = False
                    include_error = _text(exc.message, 500)
                except Exception:
                    include_applied = False
                    include_error = (
                        "could not apply worktree include files")
            runner_task = "code-" + run_key
            runner_args = [
                str(self.runner_path),
                "--task-id", runner_task,
                "--mission-id", workspace["id"],
                "--worktree", str(worktree),
                "--base-commit", base_commit,
                "--agent-cmd", agent_cmd,
                "--output-log", str(agent_log),
                "--timeout", str(timeout),
            ]
            if test_command:
                runner_args.extend(["--test-command", test_command])
            expected_paths = body.get("expectedPaths")
            if "expectedPaths" not in body and allowed_paths:
                expected_paths = allowed_paths
            if isinstance(expected_paths, list) and expected_paths:
                cleaned = [str(item)[:300] for item in expected_paths
                           if str(item).strip()][:50]
                if cleaned:
                    runner_args.extend(
                        ["--expected-paths", json.dumps(cleaned)])
            if body.get("noTests"):
                runner_args.append("--no-tests")
            if allow_empty_diff:
                runner_args.append("--allow-empty-diff")
            if project_mode == "folder":
                command = [sys.executable, "-c", _FOLDER_RUNNER_BOOTSTRAP] + \
                    runner_args
            else:
                command = [sys.executable] + runner_args
            run = {
                "id": run_key,
                "workspaceId": workspace_id,
                "projectMode": project_mode,
                "branch": branch,
                "worktree": str(worktree),
                "baseCommit": base_commit,
                "autoReleaseAt": _text(body.get("autoReleaseAt"), 80),
                "autoReleaseSeconds": body.get("autoReleaseSeconds"),
                "keepOpen": bool(body.get("keepOpen")),
                "runnerTaskId": runner_task,
                "runnerRunId": "",
                "status": "starting",
                "prompt": prompt,
                "agentCmd": agent_cmd,
                "testCommand": test_command,
                "allowedPaths": list(allowed_paths),
                "executor": executor,
                "providerId": provider_id,
                "provider": provider_id,
                "providerAgent": runtime.get("agentKind") or "",
                "providerApplied": bool(runtime.get("providerApplied")),
                "providerSwitched": bool(
                    runtime.get("providerSwitched") or provider_switch),
                "previousProviderId": previous_provider_id,
                "providerNote": _text(runtime.get("reason"), 500),
                "selectionDelivery": _text(
                    runtime.get("selectionDelivery"), 40),
                "model": model,
                "effort": effort,
                "modelApplied": bool(runtime.get("modelApplied")),
                "effortApplied": bool(runtime.get("effortApplied")),
                "ignoredModel": _text(ignored.get("model"), 200),
                "ignoredEffort": _text(ignored.get("effort"), 20),
                "runtimeOptions": runtime,
                "modelNote": _text(runtime.get("reason"), 500),
                "requestedProviderId": _text(
                    body.get("requestedProviderId") or provider_id, 80),
                "requestedModel": _text(
                    body.get("requestedModel") or model, 200),
                "requestedEffort": _text(
                    body.get("requestedEffort") or effort, 20),
                "handoffTokenBudget": handoff_budget,
                "handoff": (
                    dict(body.get("handoff"))
                    if isinstance(body.get("handoff"), dict) else {}),
                "permission": permission,
                "permissionMode": permission_mode,
                "allowEmptyDiff": allow_empty_diff,
                "baseBranch": base_branch,
                "worktreeMode": worktree_mode,
                "worktreeReused": worktree_reused,
                "worktreeIncludeApplied": include_applied,
                "worktreeInclude": include_summary,
                "worktreeIncludeError": include_error,
                "parentWorktree": parent_worktree,
                "parentDispatchId": _text(body.get("parentDispatchId"), 80),
                "missionId": _text(body.get("missionId"), 80),
                "taskId": _text(body.get("taskId"), 80),
                "parentRunId": (_text(body.get("parentRunId"), 80) or
                                parent_code_run_id),
                "feedback": "" if body.get("feedback") is None else str(
                    body.get("feedback")),
                "setupCommand": setup_command,
                "runCommand": run_command,
                "savePolicy": save_policy,
                "setupMode": setup_mode,
                "setupKey": setup_key,
                "setupStatus": setup_status,
                "setupExecuted": False,
                "setupReused": setup_reused,
                "setupReusedFromRunId": setup_reused_from,
                "setupExitCode": None,
                "setupOutput": "",
                "setupError": "",
                "setupLog": str(setup_log_path) if setup_command else "",
                "setupEvidence": marker if setup_reused else {},
                "readinessCommand": readiness_command,
                "readinessTimeout": readiness_timeout,
                "readinessStatus": (
                    "pending" if readiness_command else "not_configured"),
                "readinessReady": False,
                "readinessProbed": False,
                "readinessExitCode": None,
                "readinessOutput": "",
                "readinessError": "",
                "readinessLog": (
                    str(readiness_log_path) if readiness_command else ""),
                "readinessStartedAt": "",
                "readinessEndedAt": "",
                "failedStage": "",
                "timeout": timeout,
                "pid": 0,
                "pidStart": "",
                "pidPgid": 0,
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
                "worktreeState": (
                    "folder" if project_mode == "folder" else "present"),
                "worktreeReleasedAt": "",
                "worktreeReleasedBy": "",
                "worktreeRetainReason": "",
                "worktreeRetainDetail": "",
                "worktreeCheckedAt": "",
            }
            if setup_reused and isinstance(marker, dict):
                run["setupExitCode"] = marker.get("exitCode")
                run["setupOutput"] = _text(marker.get("output"), 20000)
                run["setupLog"] = _text(marker.get("log"), 500)
                run["setupStartedAt"] = marker.get("startedAt") or ""
                run["setupEndedAt"] = marker.get("endedAt") or ""
            self.data["runs"].append(run)
            env = os.environ.copy()
            if local_agents:
                # Finder/app launches often have a minimal PATH; make npm-
                # installed agents (Codex) able to find Node in their runtime.
                env["PATH"] = local_agents.path_env()
            env["BRIDGE_STATE_DIR"] = str(self.state_dir)
            env["AGENT_OFFICE_PROMPT"] = prompt
            env["AGENT_OFFICE_WORKSPACE"] = str(repo)
            env["AGENT_OFFICE_WORKTREE"] = str(worktree)
            env["AGENT_OFFICE_RUN_ID"] = run_key
            env["AGENT_OFFICE_PROJECT_MODE"] = project_mode
            env["AGENT_OFFICE_PERMISSION_MODE"] = permission_mode
            env["AGENT_OFFICE_PROVIDER_ID"] = provider_id
            env["AGENT_OFFICE_MODEL"] = model
            env["AGENT_OFFICE_EFFORT"] = effort
            if test_command:
                env["AGENT_OFFICE_TEST_COMMAND"] = test_command
            extra_env = body.get("env")
            if isinstance(extra_env, dict):
                for key, value in extra_env.items():
                    key = str(key)
                    if re.match(r"^AGENT_OFFICE_[A-Z0-9_]+$", key):
                        env[key] = str(value)[:4000]
            need_setup = bool(
                not worktree_reused and setup_command and
                setup_mode != "skip" and not setup_reused)
            if need_setup:
                now = _now()
                marker = {
                    "key": setup_key,
                    "workspaceId": workspace_id,
                    "runId": run_key,
                    "command": setup_command,
                    "commandSha": setup_sha,
                    "status": "running",
                    "ownerPid": os.getpid(),
                    "exitCode": None,
                    "output": "",
                    "error": "",
                    "timedOut": False,
                    "startedAt": now,
                    "endedAt": "",
                    "worktree": str(worktree),
                    "projectMode": project_mode,
                    "worktreeMode": worktree_mode,
                    "branch": branch,
                    "baseBranch": base_branch,
                    "log": str(setup_log_path),
                    "executed": True,
                }
                self.data.setdefault("setupRuns", {})[setup_key] = marker
                run["setupStatus"] = "running"
                run["setupExecuted"] = True
                run["setupStartedAt"] = now
                setup_run_key = run_key
            self._save()

        if need_setup:
            result = self._run_setup_command(
                setup_command, worktree, env, setup_log_path, setup_timeout)
            with self.lock:
                run = self._find_run(setup_run_key)
                marker = self.data.setdefault("setupRuns", {}).get(setup_key)
                if not run or not marker:
                    raise CodeWorkspaceError(
                        "worktree setup state disappeared",
                        "setup_state_missing", 500, stage="worktree_setup")
                output_tail = _text(result.get("output"), 20000)
                failed = result.get("timedOut") or result.get("exitCode") != 0
                error_text = ""
                if result.get("timedOut"):
                    error_text = "worktree setup hook timed out after %ss" % setup_timeout
                elif failed:
                    error_text = "worktree setup hook exited with code %s" % (
                        result.get("exitCode"),)
                marker.update({
                    "status": "failed" if failed else "succeeded",
                    "exitCode": result.get("exitCode"),
                    "output": output_tail,
                    "error": error_text,
                    "timedOut": bool(result.get("timedOut")),
                    "endedAt": result.get("endedAt") or _now(),
                })
                run["setupStatus"] = "failed" if failed else "succeeded"
                run["setupExitCode"] = result.get("exitCode")
                run["setupOutput"] = output_tail
                run["setupError"] = error_text
                run["setupLog"] = str(setup_log_path)
                run["setupEndedAt"] = marker.get("endedAt") or ""
                if failed:
                    run["status"] = "failed"
                    run["failReason"] = "worktree_setup_failed"
                    run["failedStage"] = "worktree_setup"
                    run["endedAt"] = _now()
                    self._save()
                    raise self._setup_failure(marker)
                self._save()

        if readiness_command:
            with self.lock:
                run = self._find_run(run_key)
                if not run:
                    raise CodeWorkspaceError(
                        "run state disappeared before readiness probe",
                        "run_missing", 500, stage="readiness")
                started_at = _now()
                run["readinessStatus"] = "running"
                run["readinessReady"] = False
                run["readinessProbed"] = False
                run["readinessError"] = ""
                run["readinessExitCode"] = None
                run["readinessOutput"] = ""
                run["readinessStartedAt"] = started_at
                run["readinessEndedAt"] = ""
                run["readinessLog"] = str(readiness_log_path)
                self._save()
            result = self._run_setup_command(
                readiness_command, worktree, env, readiness_log_path,
                readiness_timeout)
            with self.lock:
                run = self._find_run(run_key)
                if not run:
                    raise CodeWorkspaceError(
                        "run state disappeared after readiness probe",
                        "run_missing", 500, stage="readiness")
                output_tail = _text(result.get("output"), 20000)
                timed_out = bool(result.get("timedOut"))
                failed = timed_out or result.get("exitCode") != 0
                readiness_status = (
                    "timeout" if timed_out else
                    ("failed" if failed else "ready"))
                error_text = ""
                if timed_out:
                    error_text = (
                        "readiness probe timed out after %ss" %
                        readiness_timeout)
                elif failed:
                    error_text = (
                        "readiness probe exited with code %s" %
                        (result.get("exitCode"),))
                run.update({
                    "readinessStatus": readiness_status,
                    "readinessReady": readiness_status == "ready",
                    "readinessProbed": True,
                    "readinessExitCode": result.get("exitCode"),
                    "readinessOutput": output_tail,
                    "readinessError": error_text,
                    "readinessLog": str(readiness_log_path),
                    "readinessEndedAt": result.get("endedAt") or _now(),
                })
                if failed:
                    run["status"] = "failed"
                    run["failReason"] = (
                        "readiness_timeout" if timed_out else
                        "readiness_failed")
                    run["failedStage"] = "readiness"
                    run["endedAt"] = _now()
                    self._save()
                    raise self._readiness_failure(run)
                self._save()

        with self.lock:
            run = self._find_run(run_key)
            if not run:
                raise CodeWorkspaceError(
                    "run state disappeared before launch",
                    "run_missing", 500, stage="worker_start")
            worktree = Path(run.get("worktree") or "")
            try:
                with open(log_path, "wb") as log:
                    proc = subprocess.Popen(
                        command, cwd=str(worktree), env=env, stdout=log,
                        stderr=subprocess.STDOUT, start_new_session=True)
                run["pid"] = proc.pid
                run["pidStart"] = process_start_identity(proc.pid)
                try:
                    run["pidPgid"] = os.getpgid(proc.pid)
                except OSError:
                    run["pidPgid"] = proc.pid
                self._runner_procs[run_key] = proc
                self._save()
            except Exception as exc:
                run["status"] = "failed"
                run["failReason"] = "runner_start_failed"
                run["failedStage"] = "worker_start"
                run["autoError"] = str(exc)[:300]
                self._save()
                if not worktree_reused and project_mode != "folder":
                    try:
                        self._git(repo, "worktree", "remove", "--force",
                                  str(worktree))
                    except Exception:
                        pass
                raise CodeWorkspaceError(
                    "could not start runner: " + str(exc)[:300],
                    "runner_start_failed", 500, stage="worker_start")
            public = self._public_run(run)
            if permission == "auto" and auto_callback:
                threading.Thread(
                    target=self._auto_watch, args=(run_key, auto_callback),
                    name="ao-code-auto-" + run_key, daemon=True).start()
            return public

    def _poll_runner(self, run):
        key = str((run or {}).get("id") or "")
        proc = self._runner_procs.get(key)
        if proc is None:
            return None
        code = proc.poll()
        if code is not None:
            self._runner_procs.pop(key, None)
        return code

    def _runner_liveness(self, run):
        self._poll_runner(run)
        return pid_liveness(
            (run or {}).get("pid"),
            (run or {}).get("pidStart") or "",
            (run or {}).get("pidPgid") or 0,
        )

    def process_liveness(self, run_id, reconcile=True):
        """Return PID/group liveness for a code run without PID-reuse guesses."""
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            changed = self._reconcile(run) if reconcile else False
            if changed:
                self._save()
            self._poll_runner(run)
            snapshot = dict(run)

        runner = pid_liveness(
            snapshot.get("pid"),
            snapshot.get("pidStart") or "",
            snapshot.get("pidPgid") or 0,
        )
        agent_info = {
            "pgid": 0,
            "alive": False,
            "verified": True,
            "state": "missing",
            "proof": "no_runner_run",
            "expectedStart": "",
            "observedStart": "",
        }
        runner_run_id = str(snapshot.get("runnerRunId") or "")
        db_path = agentdb.default_db_path(self.state_dir)
        if runner_run_id and Path(db_path).exists():
            conn = None
            try:
                conn = agentdb.connect(db_path)
                row = conn.execute(
                    "SELECT session_pgid FROM runs WHERE id=?",
                    (runner_run_id,),
                ).fetchone()
                if row:
                    pgid = _positive_pid(row["session_pgid"])
                    event = agent_spawn_event(conn, runner_run_id, pgid)
                    agent_info = group_liveness(
                        pgid, event.get("proc_start") or "")
            except Exception:
                pass
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass

        status = str(snapshot.get("status") or "")
        terminal = status in (
            "done", "waiting_approval", "committed", "failed", "stopped")
        if runner.get("state") == "live":
            state, proof = "live", runner.get("proof") or "process_identity"
            pid = runner.get("pid") or 0
        elif agent_info.get("alive"):
            state = "live" if agent_info.get("verified") else "unverifiable"
            proof = ("agent_group_alive" if agent_info.get("verified")
                     else agent_info.get("proof") or "agent_group_unverified")
            pid = agent_info.get("pgid") or 0
        elif runner.get("state") == "unverifiable":
            state = "unverifiable"
            proof = runner.get("proof") or "pid_identity_unreadable"
            pid = runner.get("pid") or 0
        elif agent_info.get("state") == "unreadable":
            state, proof = "unverifiable", agent_info.get("proof") or "group_unreadable"
            pid = agent_info.get("pgid") or 0
        elif terminal and not runner.get("pid") and not agent_info.get("pgid"):
            state, proof, pid = "exited", "runner_terminal", 0
        else:
            state, proof = "exited", "processes_exited"
            pid = runner.get("pid") or agent_info.get("pgid") or 0

        return {
            "runId": run_id,
            "status": status,
            "state": state,
            "proof": proof,
            "pid": pid,
            "pgid": runner.get("pgid") or 0,
            "pidAlive": bool(runner.get("pidAlive")) or bool(agent_info.get("alive")),
            "identityMatches": runner.get("identityMatches"),
            "runner": runner,
            "agentGroup": agent_info,
            "checkedAt": _now(),
        }

    def recover_runs(self):
        """Reconcile persisted active code runs on bridge startup."""
        with self.lock:
            changed = False
            for run in list(self.data.get("runs") or []):
                if run.get("status") not in ("starting", "queued", "running"):
                    continue
                try:
                    changed = self._reconcile(run) or changed
                except Exception:
                    pass
            if changed:
                self._save()
            return changed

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
            if not row:
                return self._mark_if_runner_gone(run)
            row = dict(row)
            if row["status"] in ("queued", "running"):
                liveness = self._runner_liveness(run)
                if liveness.get("state") == "exited":
                    # Re-read before changing state: the runner may have
                    # committed its terminal evidence immediately before exit.
                    fresh = conn.execute(
                        "SELECT * FROM runs WHERE id=?", (row["id"],)).fetchone()
                    if fresh:
                        fresh = dict(fresh)
                        if fresh["status"] in ("queued", "running"):
                            agentdb.set_run_status(
                                conn, fresh["id"], "failed",
                                fail_reason="orphaned",
                                blocked_note=(
                                    "runner exited before recording a terminal status"))
                            agentdb.add_event(
                                conn, "run", "", "run", fresh["id"],
                                {"status": "failed",
                                 "fail_reason": "orphaned",
                                 "source": "code_workspace_reconcile",
                                 "proof": liveness.get("proof") or ""})
                            fresh = agentdb.get_run(conn, fresh["id"]) or fresh
                        row = fresh
        finally:
            conn.close()
        changed = False
        folder_mode = (
            run.get("projectMode") == "folder" or
            run.get("worktreeMode") == "folder")
        accepted_in_place = folder_mode and bool(run.get("acceptedAt"))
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
            if accepted_in_place and key == "status":
                continue
            if run.get(key) != value:
                run[key] = value
                changed = True
        if (run.get("status") == "done" and not run.get("committedAt")
                and not folder_mode):
            run["committedAt"] = row["merged_at"] or _now()
            run["mergeCommit"] = row["head_commit"] or ""
            changed = True
        if changed:
            run["updatedAt"] = _now()
        return changed

    def _mark_if_runner_gone(self, run):
        if run.get("status") not in ("starting", "queued", "running"):
            return False
        liveness = self._runner_liveness(run)
        if liveness.get("state") == "exited":
            run["status"] = "failed"
            run["failReason"] = "runner_exited_without_run"
            run["endedAt"] = _now()
            return True
        return False

    # -------------------------------------------------- worktree lifecycle

    @staticmethod
    def _resolved_path(value):
        raw = str(value or "").strip()
        if not raw:
            return None
        try:
            return Path(raw).expanduser().resolve()
        except OSError:
            return Path(raw).expanduser()

    @staticmethod
    def _pid_alive(pid):
        try:
            pid = int(pid or 0)
        except (TypeError, ValueError):
            return False, "unverifiable"
        if pid <= 0:
            return False, "no_pid"
        try:
            os.kill(pid, 0)
            return True, "pid_alive"
        except ProcessLookupError:
            return False, "pid_gone"
        except PermissionError:
            return True, "pid_unreadable"
        except OSError:
            return False, "pid_unknown"

    def _workspace_repo_for_run(self, run):
        workspace = self._find_workspace(
            str((run or {}).get("workspaceId") or ""))
        if not workspace:
            return None, ""
        raw = str(workspace.get("path") or "")
        repo = Path(raw).expanduser() if raw else None
        if not repo or not repo.is_dir():
            return None, "workspace_missing"
        try:
            return repo.resolve(), ""
        except OSError:
            return repo, ""

    def _worktree_registered(self, repo, path):
        if not repo or not path:
            return False, "missing_repo"
        try:
            entries = self._worktree_entries(repo)
        except CodeWorkspaceError as exc:
            return False, str(exc)
        wanted = self._resolved_path(path)
        return any(
            entry.get("path") == wanted for entry in entries), ""

    def _merge_target_ref(self, repo, run):
        base_branch = _safe_branch_name(
            (run or {}).get("baseBranch") or "")
        if base_branch:
            try:
                _, canonical = self._resolve_base_branch(repo, base_branch)
                return "refs/heads/" + canonical, canonical
            except CodeWorkspaceError:
                # Fall back to the project's current branch below.
                pass
        current = self._git(repo, "symbolic-ref", "--short", "-q", "HEAD")
        branch = (current.stdout or "").strip() if current.returncode == 0 else ""
        if branch:
            return "refs/heads/" + branch, branch
        return "HEAD", "HEAD"

    def _inspect_branch_resource(self, repo, worktree, branch,
                                 merge_target_ref, merge_target_branch,
                                 shared_refs, project_mode):
        """Inspect local branch safety without network calls or force deletion."""
        name = _text(branch, 200)
        out = {
            "name": name,
            "exists": False,
            "head": "",
            "merged": False,
            "pushed": False,
            "unpushed": False,
            "pushStatus": "no_branch",
            "remote": "",
            "remoteTrackingRef": "",
            "aheadOfRemote": None,
            "inUse": False,
            "deleteSafe": False,
            "reclaimable": False,
            "retainReasons": [],
            "retainDetail": "",
        }
        if project_mode == "folder":
            out["pushStatus"] = "folder"
            out["retainReasons"] = ["folder_project"]
            out["retainDetail"] = "folder projects have no branch resource"
            return out
        if not name:
            out["retainReasons"] = ["detached_head"]
            out["retainDetail"] = "worker is not on a named local branch"
            return out
        if not repo:
            out["retainReasons"] = ["workspace_missing"]
            out["retainDetail"] = "workspace repository is unavailable"
            return out
        try:
            _safe_branch_name(name)
        except CodeWorkspaceError:
            out["retainReasons"] = ["invalid_branch"]
            out["retainDetail"] = "branch name is invalid"
            return out

        branch_ref = "refs/heads/" + name
        resolved = self._git(
            repo, "rev-parse", "--verify", branch_ref + "^{commit}")
        branch_head = (
            resolved.stdout.strip()
            if resolved.returncode == 0 else "")
        out["exists"] = bool(branch_head)
        out["head"] = branch_head
        if not branch_head:
            out["retainReasons"] = ["branch_missing"]
            out["retainDetail"] = "local branch no longer exists"
            return out

        if merge_target_ref:
            merged = self._git(
                repo, "merge-base", "--is-ancestor",
                branch_head, merge_target_ref)
            out["merged"] = merged.returncode == 0

        try:
            remotes_result = self._git(repo, "remote")
            remotes = [
                line.strip() for line in
                (remotes_result.stdout or "").splitlines()
                if line.strip()
            ][:20] if remotes_result.returncode == 0 else []
        except CodeWorkspaceError:
            remotes = []
        valid_remotes = []
        for remote in remotes:
            try:
                valid_remotes.append(_safe_remote(remote))
            except CodeWorkspaceError:
                continue
        candidates = []
        for remote in valid_remotes:
            remote_ref = "refs/remotes/%s/%s" % (remote, name)
            resolved_remote = self._git(
                repo, "rev-parse", "--verify",
                remote_ref + "^{commit}")
            if resolved_remote.returncode == 0 and \
                    resolved_remote.stdout.strip():
                candidates.append((remote, remote_ref))
        selected = None
        for remote, remote_ref in candidates:
            contained = self._git(
                repo, "merge-base", "--is-ancestor",
                branch_head, remote_ref)
            if contained.returncode == 0:
                selected = (remote, remote_ref, True)
                break
        if selected is None and candidates:
            selected = (candidates[0][0], candidates[0][1], False)
        if selected:
            remote, remote_ref, pushed = selected
            out["remote"] = remote
            out["remoteTrackingRef"] = remote_ref
            out["pushed"] = bool(pushed)
            out["pushStatus"] = "pushed" if pushed else "not_pushed"
            ahead = self._git(
                repo, "rev-list", "--count",
                remote_ref + ".." + branch_ref)
            if ahead.returncode == 0:
                try:
                    out["aheadOfRemote"] = max(
                        0, int((ahead.stdout or "0").strip()))
                except ValueError:
                    out["aheadOfRemote"] = None
        else:
            out["pushStatus"] = "not_pushed" if valid_remotes else "no_remote"
        out["unpushed"] = not out["pushed"]

        try:
            registered = self._find_worktree_for_branch(repo, name)
        except CodeWorkspaceError:
            registered = None
        current_path = self._resolved_path(worktree) if worktree else None
        registered_path = (
            self._resolved_path(registered.get("path"))
            if registered else None)
        out["inUse"] = bool(registered)
        reasons = []

        def retain(reason, detail=""):
            if reason not in reasons:
                reasons.append(reason)
            if detail and not out["retainDetail"]:
                out["retainDetail"] = detail

        if merge_target_branch and name == merge_target_branch:
            retain(
                "base_branch_protected",
                "merge target branch is never deleted by cleanup")
        if not out["merged"]:
            retain(
                "unmerged_commits",
                "branch HEAD is not contained in the merge target")
        if out["unpushed"]:
            retain(
                "unpushed_commits",
                "branch HEAD is not present in a local remote-tracking ref")
        if shared_refs:
            retain(
                "shared_worktree",
                "%d shared reference(s)" % len(shared_refs))
        if registered_path and (
                not current_path or registered_path != current_path):
            retain(
                "branch_in_use",
                "branch is checked out by another worktree")
        out["retainReasons"] = reasons
        out["deleteSafe"] = not reasons
        out["reclaimable"] = bool(out["deleteSafe"])
        return out

    def _inspect_worktree_locked(self, run):
        """Compare persisted run metadata with the actual worktree and Git."""
        now = _now()
        project_mode = (
            run.get("projectMode")
            if run.get("projectMode") in PROJECT_MODES else "git")
        if run.get("worktreeMode") == "folder":
            project_mode = "folder"
        raw_path = str(run.get("worktree") or "")
        path = self._resolved_path(raw_path)
        repo, repo_error = self._workspace_repo_for_run(run)
        exists = bool(path and path.is_dir())
        registered = False
        registry_error = ""
        if path and repo and project_mode != "folder":
            registered, registry_error = self._worktree_registered(repo, path)
        branch = _text(run.get("branch"), 200)
        head = ""
        base = str(run.get("baseCommit") or "").strip()
        merge_target_ref = ""
        merge_target_branch = ""
        ahead = None
        merged = False
        unmerged = False
        dirty = False
        uncommitted_paths = []
        status_error = ""
        active_state = str(run.get("status") or "")
        already_released = bool(
            run.get("worktreeReleasedAt") or
            run.get("worktreeState") == "released")
        process_liveness = self._runner_liveness(run)
        process_alive = bool(process_liveness.get("alive"))
        process_proof = process_liveness.get("proof") or "pid_unknown"
        if active_state not in ("starting", "queued", "running"):
            process_alive = False
            process_proof = "runner_terminal"
        if exists and project_mode != "folder":
            status = self._git(
                path, "status", "--porcelain", "--untracked-files=normal")
            if status.returncode != 0:
                status_error = (
                    status.stderr or status.stdout or "git status failed"
                )[:300]
            else:
                uncommitted_paths = [
                    line for line in (status.stdout or "").splitlines()
                    if line.strip()
                ][:100]
                dirty = bool(uncommitted_paths)
            symbolic = self._git(
                path, "symbolic-ref", "--short", "-q", "HEAD")
            if symbolic.returncode == 0 and symbolic.stdout.strip():
                branch = symbolic.stdout.strip()
            resolved_head = self._git(path, "rev-parse", "HEAD")
            if resolved_head.returncode == 0:
                head = resolved_head.stdout.strip()
        elif exists and project_mode == "folder":
            folder_status = self._git(
                path, "status", "--porcelain", "--untracked-files=normal")
            if folder_status.returncode == 0:
                uncommitted_paths = [
                    line for line in (folder_status.stdout or "").splitlines()
                    if line.strip()
                ][:100]
                dirty = bool(uncommitted_paths)
            else:
                dirty = False

        if repo and project_mode != "folder":
            merge_target_ref, merge_target_branch = self._merge_target_ref(
                repo, run)
            if run.get("baseMergedAt"):
                merged = True
            elif head and base and head == base:
                merged = True
            elif head and merge_target_ref:
                contained = self._git(
                    repo, "merge-base", "--is-ancestor", head,
                    merge_target_ref)
                merged = contained.returncode == 0
            if head and base:
                counted = self._git(
                    path, "rev-list", "--count", base + ".." + head)
                if counted.returncode == 0:
                    try:
                        ahead = int((counted.stdout or "0").strip())
                    except ValueError:
                        ahead = None
            unmerged = bool(
                head and not merged and (not base or head != base))

        shared_refs = []
        self_path = path.resolve() if path and path.exists() else path
        for other in self.data.get("runs") or []:
            if other is run:
                continue
            if (other.get("worktreeReleasedAt") or
                    other.get("worktreeState") == "released"):
                continue
            other_path = self._resolved_path(other.get("worktree"))
            same_path = bool(
                self_path and other_path and self_path == other_path)
            same_branch = bool(
                branch and _text(other.get("branch"), 200) == branch)
            if same_path or same_branch:
                shared_refs.append({
                    "runId": other.get("id") or "",
                    "path": str(other_path or ""),
                    "branch": _text(other.get("branch"), 200),
                })
        reused = bool(
            run.get("worktreeReused") or
            run.get("worktreeMode") == "reuse")
        if reused and not shared_refs:
            shared_refs.append({
                "runId": "",
                "path": str(path or ""),
                "branch": branch,
                "reason": "reused_worktree",
            })
        branch_resource = self._inspect_branch_resource(
            repo, path, branch, merge_target_ref, merge_target_branch,
            shared_refs, project_mode)

        reasons = []
        details = []

        def retain(reason, detail=""):
            if reason and reason not in reasons:
                reasons.append(reason)
            if detail:
                details.append(str(detail)[:300])

        if project_mode == "folder":
            retain("folder_project", "folder projects run in place")
        if not exists and not already_released and registered:
            retain("worktree_missing", "worktree directory is missing")
        if exists and project_mode != "folder" and not registered:
            retain(
                "worktree_unregistered",
                registry_error or "directory is not a registered Git worktree")
        if repo_error:
            retain("workspace_error", repo_error)
        if registry_error and not registry_error.startswith("workspace"):
            retain("inspect_error", registry_error)
        if status_error:
            retain("inspect_error", status_error)
        if dirty:
            retain(
                "uncommitted_changes",
                "%d uncommitted path(s)" % len(uncommitted_paths))
        if unmerged:
            retain(
                "unmerged_changes",
                "HEAD is not contained in " +
                (merge_target_branch or merge_target_ref or "base"))
        if shared_refs:
            retain(
                "shared_worktree",
                "%d shared reference(s)" % len(shared_refs))
        if process_alive:
            retain("process_alive", process_proof)
        if (active_state in ("starting", "queued", "running") and
                process_liveness.get("state") != "exited"):
            retain("active_run", process_proof or active_state)
        if (active_state == "waiting_approval" and
                not merged and
                not run.get("acceptedAt") and
                not run.get("mergedAt") and
                not already_released):
            # The worktree is the merge source of a run that is still waiting
            # for a human decision; releasing it would leave an approval that
            # can never be executed.
            retain(
                "pending_approval",
                "run is waiting for approval; its worktree is the merge source")

        if project_mode == "folder":
            state = "folder"
        elif exists:
            state = "retained" if reasons else "present"
        elif already_released:
            state = "released"
        else:
            state = "missing"

        return {
            "runId": run.get("id") or "",
            "path": str(path or ""),
            "branch": branch,
            "projectMode": project_mode,
            "worktreeMode": run.get("worktreeMode") or "",
            "worktreeReused": reused,
            "exists": exists,
            "registered": registered,
            "state": state,
            "head": head,
            "baseCommit": base,
            "ahead": ahead,
            "merged": merged,
            "mergeTarget": merge_target_branch or merge_target_ref,
            "dirty": dirty,
            "uncommitted": dirty,
            "uncommittedPaths": uncommitted_paths,
            "unmerged": unmerged,
            "sharedRefs": shared_refs,
            "branchResource": branch_resource,
            "processAlive": process_alive,
            "processProof": process_proof,
            "activeRunState": active_state,
            "safeToRelease": not reasons,
            "retainReasons": reasons,
            "retainDetail": "; ".join(details)[:1000],
            "retainReason": reasons[0] if reasons else "",
            "checkedAt": now,
            "error": "; ".join(details)[:1000] if status_error else "",
        }

    def expire_orphan_approvals(self):
        """Fail approvals whose merge source was released or deleted.

        A ``waiting_approval`` run whose worktree is gone can never be
        merged, so keeping it queued shows a decision the owner cannot make.
        The repair is idempotent and only touches runs that are provably
        unmergeable: no worktree directory, no live runner process, not
        accepted and not merged. Returns the ids it changed.
        """
        expired = []
        with self.lock:
            changed = False
            for run in self.data.get("runs") or []:
                if str(run.get("status") or "").lower() != "waiting_approval":
                    continue
                if run.get("acceptedAt") or run.get("mergedAt"):
                    continue
                if run.get("approvalExpiredAt"):
                    continue
                path = self._resolved_path(run.get("worktree"))
                if path and path.is_dir():
                    continue
                try:
                    if self._runner_liveness(run).get("alive"):
                        continue
                except Exception:
                    continue
                now = _now()
                run["status"] = "failed"
                run["failReason"] = "worktree_released_before_approval"
                run["approvalExpiredAt"] = now
                run["approvalExpiredReason"] = "worktree_missing"
                run["worktreeState"] = "released"
                run["worktreeCheckedAt"] = now
                run["endedAt"] = run.get("endedAt") or now
                run["updatedAt"] = now
                changed = True
                expired.append(str(run.get("id") or ""))
            if changed:
                self._save()
        return expired

    def inspect_worktree(self, run_id):
        """Read-only view of the actual worktree for one Code Workspace run."""
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError(
                    "run not found", "not_found", 404)
            changed = self._reconcile(run)
            if changed:
                self._save()
            return self._inspect_worktree_locked(run)

    def release_run_worktree(self, run_id, reason="released",
                             released_by="", extra_retain_reasons=None):
        """Remove a worktree only after proving it is safe to discard."""
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError(
                    "run not found", "not_found", 404)
            changed = self._reconcile(run)
            inspection = self._inspect_worktree_locked(run)
            if (run.get("worktreeReleasedAt") and
                    not inspection.get("exists") and
                    not inspection.get("registered")):
                if changed:
                    self._save()
                return {
                    "ok": True,
                    "released": True,
                    "already": True,
                    "retained": False,
                    "state": "released",
                    "reason": reason,
                    "inspection": inspection,
                    "path": inspection.get("path") or "",
                    "branch": inspection.get("branch") or "",
                }
            if (not inspection.get("exists") and
                    inspection.get("registered") and
                    (inspection.get("projectMode") or "git") != "folder"):
                # The worktree directory is gone but Git still lists it as
                # prunable; clear the stale registration before judging.
                repo, repo_error = self._workspace_repo_for_run(run)
                if repo and not repo_error:
                    removed = self._git(
                        repo, "worktree", "remove",
                        str(inspection.get("path") or ""), timeout=60)
                    if removed.returncode != 0:
                        self._git(repo, "worktree", "prune")
                    inspection = self._inspect_worktree_locked(run)
            extra = [
                _text(item, 80) for item in (extra_retain_reasons or [])
                if _text(item, 80)
            ]
            reasons = list(inspection.get("retainReasons") or [])
            for item in extra:
                if item not in reasons:
                    reasons.append(item)
            project_mode = inspection.get("projectMode") or "git"
            if reasons:
                state = "folder" if project_mode == "folder" else "retained"
                run["worktreeState"] = state
                run["worktreeRetainReason"] = reasons[0]
                run["worktreeRetainDetail"] = (
                    inspection.get("retainDetail") or
                    ", ".join(reasons))[:1000]
                run["worktreeCheckedAt"] = inspection.get("checkedAt") or _now()
                run["updatedAt"] = _now()
                self._save()
                return {
                    "ok": True,
                    "released": False,
                    "already": False,
                    "retained": True,
                    "state": state,
                    "reason": reasons[0],
                    "reasons": reasons,
                    "detail": run["worktreeRetainDetail"],
                    "inspection": inspection,
                    "path": inspection.get("path") or "",
                    "branch": inspection.get("branch") or "",
                }
            if not inspection.get("exists"):
                run["worktreeState"] = "released"
                run["worktreeReleasedAt"] = _now()
                run["worktreeReleasedBy"] = _text(released_by, 160) or "system"
                run["worktreeRetainReason"] = ""
                run["worktreeRetainDetail"] = ""
                run["worktreeCheckedAt"] = _now()
                run["updatedAt"] = _now()
                self._save()
                return {
                    "ok": True,
                    "released": True,
                    "already": True,
                    "retained": False,
                    "state": "released",
                    "reason": reason,
                    "inspection": inspection,
                    "path": inspection.get("path") or "",
                    "branch": inspection.get("branch") or "",
                }
            repo, repo_error = self._workspace_repo_for_run(run)
            path = self._resolved_path(run.get("worktree") or "")
            if not repo or repo_error or not path:
                return {
                    "ok": False,
                    "released": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": repo_error or "workspace_missing",
                    "code": "worktree_release_failed",
                    "error": repo_error or "workspace is unavailable",
                    "inspection": inspection,
                    "path": str(path or ""),
                    "branch": inspection.get("branch") or "",
                }
            removed = self._git(
                repo, "worktree", "remove", str(path), timeout=60)
            if removed.returncode != 0:
                error_text = (
                    removed.stderr or removed.stdout or
                    "git worktree remove failed")[:500]
                run["worktreeState"] = "retained"
                run["worktreeRetainReason"] = "remove_failed"
                run["worktreeRetainDetail"] = error_text
                run["worktreeCheckedAt"] = _now()
                run["updatedAt"] = _now()
                self._save()
                return {
                    "ok": False,
                    "released": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": "remove_failed",
                    "code": "worktree_remove_failed",
                    "error": error_text,
                    "inspection": inspection,
                    "path": str(path),
                    "branch": inspection.get("branch") or "",
                }
            exists_after = path.is_dir()
            registered_after, registry_error = self._worktree_registered(
                repo, path)
            if exists_after or registered_after:
                error_text = (
                    "worktree remains after git remove" +
                    (": " + registry_error if registry_error else ""))
                run["worktreeState"] = "retained"
                run["worktreeRetainReason"] = "remove_unverified"
                run["worktreeRetainDetail"] = error_text
                run["worktreeCheckedAt"] = _now()
                run["updatedAt"] = _now()
                self._save()
                return {
                    "ok": False,
                    "released": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": "remove_unverified",
                    "code": "worktree_remove_unverified",
                    "error": error_text,
                    "inspection": inspection,
                    "path": str(path),
                    "branch": inspection.get("branch") or "",
                }
            now = _now()
            run["worktreeState"] = "released"
            run["worktreeReleasedAt"] = now
            run["worktreeReleasedBy"] = _text(released_by, 160) or "system"
            run["worktreeRetainReason"] = ""
            run["worktreeRetainDetail"] = ""
            run["worktreeCheckedAt"] = now
            run["updatedAt"] = now
            self._save()
            return {
                "ok": True,
                "released": True,
                "already": False,
                "retained": False,
                "state": "released",
                "reason": reason,
                "inspection": inspection,
                "path": str(path),
                "branch": inspection.get("branch") or "",
            }

    def delete_run_branch(self, run_id, released_by="",
                          allow_merged_unpushed=False):
        """Delete a merged, pushed branch only after non-force safety checks.

        When ``allow_merged_unpushed`` is true and the branch HEAD is merged
        into the local merge target, a branch that was never pushed to a
        remote is acceptable: ``unpushed_commits`` alone no longer retains it
        (all other retain reasons still apply, and deletion stays non-force
        via ``git branch -d``).
        """
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError(
                    "run not found", "not_found", 404)
            self._reconcile(run)
            inspection = self._inspect_worktree_locked(run)
            branch_resource = (
                inspection.get("branchResource")
                if isinstance(inspection.get("branchResource"), dict)
                else {})
            branch = _text(branch_resource.get("name"), 200)
            base = {
                "ok": True,
                "deleted": False,
                "already": False,
                "retained": False,
                "state": "not_deleted",
                "reason": "",
                "reasons": list(
                    branch_resource.get("retainReasons") or []),
                "branch": branch,
                "path": inspection.get("path") or "",
                "inspection": inspection,
                "branchResource": branch_resource,
            }
            if allow_merged_unpushed and branch_resource.get("merged") is True:
                base["reasons"] = [
                    reason for reason in base["reasons"]
                    if reason != "unpushed_commits"]
            if inspection.get("projectMode") == "folder":
                base.update({
                    "retained": True,
                    "state": "folder",
                    "reason": "folder_project",
                    "reasons": ["folder_project"],
                })
                return base
            if not branch_resource.get("exists"):
                base.update({
                    "already": True,
                    "state": "absent",
                    "reason": (base["reasons"][0]
                               if base["reasons"] else "branch_missing"),
                })
                return base
            if inspection.get("exists") or inspection.get("registered"):
                reasons = ["worktree_present"]
                for reason in branch_resource.get("retainReasons") or []:
                    if reason not in reasons:
                        reasons.append(reason)
                base.update({
                    "retained": True,
                    "state": "retained",
                    "reason": "worktree_present",
                    "reasons": reasons,
                })
                return base
            if base["reasons"]:
                base.update({
                    "retained": True,
                    "state": "retained",
                    "reason": base["reasons"][0],
                })
                return base
            repo, repo_error = self._workspace_repo_for_run(run)
            if not repo or repo_error:
                base.update({
                    "ok": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": repo_error or "workspace_missing",
                    "code": "branch_release_failed",
                    "error": repo_error or "workspace repository is unavailable",
                })
                return base
            try:
                registered = self._find_worktree_for_branch(repo, branch)
            except CodeWorkspaceError as exc:
                base.update({
                    "ok": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": "branch_inspect_failed",
                    "code": "branch_release_failed",
                    "error": _text(str(exc), 500),
                })
                return base
            if registered:
                base.update({
                    "retained": True,
                    "state": "retained",
                    "reason": "branch_in_use",
                    "reasons": ["branch_in_use"],
                })
                return base
            try:
                deleted = self._git(repo, "branch", "-d", branch)
            except CodeWorkspaceError as exc:
                deleted = None
                error_text = _text(str(exc), 500)
            if deleted is None or deleted.returncode != 0:
                if deleted is not None:
                    error_text = (
                        deleted.stderr or deleted.stdout or
                        "git branch -d failed")[:500]
                now = _now()
                run["branchCleanupState"] = "release_failed"
                run["branchCleanupAt"] = now
                run["branchCleanupDetail"] = error_text
                run["updatedAt"] = now
                self._save()
                base.update({
                    "ok": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": "branch_delete_failed",
                    "code": "branch_delete_failed",
                    "error": error_text,
                })
                return base
            try:
                resolved = self._git(
                    repo, "rev-parse", "--verify", "refs/heads/" + branch)
                branch_still_exists = resolved.returncode == 0
            except CodeWorkspaceError:
                branch_still_exists = True
            if branch_still_exists:
                error_text = "branch remains after git branch -d"
                now = _now()
                run["branchCleanupState"] = "release_failed"
                run["branchCleanupAt"] = now
                run["branchCleanupDetail"] = error_text
                run["updatedAt"] = now
                self._save()
                base.update({
                    "ok": False,
                    "retained": True,
                    "state": "release_failed",
                    "reason": "branch_delete_unverified",
                    "code": "branch_delete_unverified",
                    "error": error_text,
                })
                return base
            now = _now()
            run["branchCleanupState"] = "deleted"
            run["branchCleanupAt"] = now
            run["branchCleanupBy"] = _text(released_by, 160) or "system"
            run["branchCleanupDetail"] = ""
            run["updatedAt"] = now
            self._save()
            branch_resource = dict(branch_resource)
            branch_resource.update({
                "exists": False,
                "reclaimable": False,
                "deleteSafe": False,
                "retainReasons": [],
                "retainDetail": "",
            })
            base.update({
                "ok": True,
                "deleted": True,
                "state": "deleted",
                "path": str(repo),
                "branchResource": branch_resource,
            })
            return base

    def list_orphan_worktree_directories(self):
        """List AO-owned worktree directories that no run record references."""
        with self.lock:
            referenced = set()
            roots = [self.root / "worktrees"]
            for run in self.data.get("runs") or []:
                path = self._resolved_path(run.get("worktree") or "")
                if path:
                    referenced.add(path)
                    if path.is_dir():
                        roots.append(path / ".agent-office" / "children")
            orphans = []
            seen = set()
            for root in roots:
                try:
                    entries = sorted(root.iterdir(), key=lambda p: p.name) \
                        if root.is_dir() else []
                except OSError:
                    continue
                for entry in entries:
                    if entry.is_symlink() or not entry.is_dir():
                        continue
                    resolved = self._resolved_path(entry)
                    if not resolved or resolved in seen:
                        continue
                    seen.add(resolved)
                    if resolved in referenced:
                        continue
                    orphans.append({
                        "path": str(resolved),
                        "name": entry.name,
                        "root": str(self._resolved_path(root)),
                        "reason": "unregistered_in_code_workspace_store",
                    })
            return orphans

    # ------------------------------------------------------- diff review data

    @staticmethod
    def _git_diff_text(worktree, args, ignore_whitespace=False):
        cmd = ["git", "-C", str(worktree), "diff", "--no-ext-diff",
               "--no-color"]
        if ignore_whitespace:
            cmd.append("--ignore-all-space")
        cmd.extend(args)
        env = os.environ.copy()
        env["GIT_OPTIONAL_LOCKS"] = "0"
        result = subprocess.run(cmd, capture_output=True, text=True,
                                timeout=45, env=env)
        return result.stdout if result.returncode in (0, 1) else ""

    def _untracked_diff(self, worktree):
        listed = self._git(
            worktree, "ls-files", "--others", "--exclude-standard", "-z")
        if listed.returncode != 0 or not listed.stdout:
            return ""
        chunks = []
        count = 0
        for rel in [row for row in listed.stdout.split("\x00") if row][:100]:
            if count >= 50:
                break
            path = Path(worktree) / rel
            try:
                raw = path.read_bytes()
            except OSError:
                continue
            if len(raw) > 1000000 or b"\x00" in raw:
                continue
            try:
                content = raw.decode("utf-8")
            except UnicodeDecodeError:
                continue
            body = "".join(
                line + "\n" for line in difflib.unified_diff(
                    [], content.splitlines(), fromfile="/dev/null",
                    tofile="b/" + rel, lineterm=""))
            if body:
                chunks.append(
                    "diff --git a/%s b/%s\nnew file mode 100644\n%s" % (
                        rel, rel, body))
                count += 1
        return "".join(chunks)

    def _head_sha(self, worktree):
        head = self._git(worktree, "rev-parse", "HEAD")
        return head.stdout.strip() if head.returncode == 0 else ""

    def _commit_patch(self, worktree, sha, ignore_whitespace=False):
        parents = self._git(worktree, "rev-list", "--parents", "-n", "1", sha)
        if parents.returncode != 0 or not parents.stdout.strip():
            raise CodeWorkspaceError("commit not found", "commit_not_found", 404)
        parts = parents.stdout.strip().split()
        parent = parts[1] if len(parts) > 1 else ""
        if parent:
            return self._git_diff_text(
                worktree, [parent, sha, "--"], ignore_whitespace)
        cmd = ["git", "-C", str(worktree), "show", "--no-ext-diff",
               "--no-color", "--format=", "--patch"]
        if ignore_whitespace:
            cmd.append("--ignore-all-space")
        cmd.extend([sha, "--"])
        result = subprocess.run(cmd, capture_output=True, text=True,
                                timeout=45)
        return result.stdout if result.returncode == 0 else ""

    def _commit_meta(self, worktree, sha):
        shown = self._git(
            worktree, "show", "-s", "--format=%H%x00%h%x00%s%x00%an%x00%aI",
            sha)
        if shown.returncode != 0 or not shown.stdout.strip():
            raise CodeWorkspaceError("commit not found", "commit_not_found", 404)
        values = shown.stdout.strip().split("\x00")
        if len(values) < 5:
            raise CodeWorkspaceError("commit metadata unavailable",
                                     "commit_not_found", 404)
        numstat = self._git(
            worktree, "diff-tree", "--root", "--no-commit-id", "--numstat",
            "-r", sha)
        files = []
        additions = deletions = 0
        for line in (numstat.stdout or "").splitlines():
            cells = line.split("\t", 2)
            if len(cells) != 3:
                continue
            adds = int(cells[0]) if cells[0].isdigit() else 0
            dels = int(cells[1]) if cells[1].isdigit() else 0
            additions += adds
            deletions += dels
            files.append({
                "path": cells[2], "additions": adds, "deletions": dels,
            })
        return {
            "sha": values[0],
            "shortSha": values[1],
            "subject": values[2],
            "author": values[3],
            "date": values[4],
            "files": files,
            "additions": additions,
            "deletions": deletions,
        }

    def list_commits(self, run_id, limit=50):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            folder_mode = (
                run.get("projectMode") == "folder" or
                run.get("worktreeMode") == "folder")
            if folder_mode:
                return {"runId": run_id, "commits": [],
                        "baseCommit": "", "head": "",
                        "reason": "folder projects do not have Git commits"}
            worktree = Path(run.get("worktree") or "")
            if not worktree.is_dir():
                raise CodeWorkspaceError(
                    "worktree is missing", "worktree_missing", 409)
            head = self._head_sha(worktree)
            base = str(run.get("baseCommit") or "").strip()
            revision = ""
            if base:
                ancestor = self._git(
                    worktree, "merge-base", "--is-ancestor", base, head)
                if ancestor.returncode == 0:
                    revision = "%s..%s" % (base, head)
            try:
                limit = max(1, min(100, int(limit or 50)))
            except (TypeError, ValueError):
                limit = 50
            cmd = ["git", "-C", str(worktree), "log", "--no-merges",
                   "--format=%H%x00%h%x00%s%x00%an%x00%aI", "-n",
                   str(limit), revision or head, "--"]
            logged = subprocess.run(cmd, capture_output=True, text=True,
                                    timeout=30)
            commits = []
            if logged.returncode == 0:
                for line in (logged.stdout or "").splitlines():
                    values = line.split("\x00")
                    if len(values) < 5:
                        continue
                    sha = values[0]
                    if revision and base and sha == base:
                        continue
                    try:
                        meta = self._commit_meta(worktree, sha)
                    except CodeWorkspaceError:
                        continue
                    commits.append(meta)
            return {
                "runId": run_id,
                "commits": commits,
                "baseCommit": base,
                "head": head,
                "revision": revision,
            }

    def get_diff(self, run_id, scope="turn", commit="",
                 ignore_whitespace=False, limit=50):
        scope = _normalize_diff_scope(scope)
        ignore_whitespace = _flag(ignore_whitespace)
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            changed = self._reconcile(run)
            if changed:
                self._save()
            public = self._public_run(run)
            folder_mode = (
                run.get("projectMode") == "folder" or
                run.get("worktreeMode") == "folder")
            if folder_mode:
                captured = ""
                if run.get("runnerRunId"):
                    captured = self._evidence(run["runnerRunId"], "diff")
                diff = captured if scope == "turn" else ""
                stats = _diff_stats(diff)
                return {
                    "ok": True, "runId": run_id, "scope": scope,
                    "workspaceId": public.get("workspaceId") or "",
                    "projectMode": "folder",
                    "scopeLabel": {
                        "turn": "本轮改动", "uncommitted": "未提交",
                        "branch": "分支", "commit": "Commit",
                        "commits": "Commits",
                    }[scope],
                    "branch": public.get("branch") or "",
                    "baseBranch": public.get("baseBranch") or "",
                    "baseCommit": public.get("baseCommit") or "",
                    "head": "",
                    "diff": diff[:300000],
                    "diffStat": stats["text"],
                    "stats": stats,
                    "truncated": len(diff) > 300000,
                    "ignoreWhitespace": ignore_whitespace,
                    "commits": [],
                    "commit": None,
                    "reviewComments": list(public.get("reviewComments") or []),
                    "combined": False,
                    "note": "folder 项目按运行快照展示本轮改动",
                }
            worktree = Path(run.get("worktree") or "")
            if not worktree.is_dir():
                if (scope == "turn" and run.get("runnerRunId")):
                    diff = self._evidence(run["runnerRunId"], "diff")
                    stats = _diff_stats(diff)
                    return {
                        "ok": True, "runId": run_id, "scope": scope,
                        "scopeLabel": "本轮改动",
                        "branch": public.get("branch") or "",
                        "baseBranch": public.get("baseBranch") or "",
                        "baseCommit": public.get("baseCommit") or "",
                        "head": "",
                        "diff": diff[:300000],
                        "diffStat": stats["text"],
                        "stats": stats,
                        "truncated": len(diff) > 300000,
                        "ignoreWhitespace": ignore_whitespace,
                        "commits": [], "commit": None,
                        "reviewComments": list(public.get("reviewComments") or []),
                        "combined": False,
                        "note": "worktree 已不可用，展示 runner 采集的本轮 diff",
                    }
                raise CodeWorkspaceError(
                    "worktree is missing", "worktree_missing", 409)
            head = self._head_sha(worktree)
            base = str(run.get("baseCommit") or "").strip()
            commits = []
            commit_meta = None
            combined = False
            if scope == "commits":
                listing = self.list_commits(run_id, limit=limit)
                commits = listing.get("commits") or []
                diff = ""
            elif scope == "commit":
                resolved = _safe_commit_sha(commit)
                verified = self._git(
                    worktree, "rev-parse", "--verify", resolved + "^{commit}")
                if verified.returncode != 0:
                    raise CodeWorkspaceError(
                        "commit not found", "commit_not_found", 404)
                sha = verified.stdout.strip()
                ancestor = self._git(
                    worktree, "merge-base", "--is-ancestor", sha, head or sha)
                if ancestor.returncode != 0:
                    raise CodeWorkspaceError(
                        "commit is not reachable from the worker branch",
                        "commit_not_found", 404)
                commit_meta = self._commit_meta(worktree, sha)
                diff = self._commit_patch(worktree, sha, ignore_whitespace)
            elif scope == "uncommitted":
                tracked = self._git_diff_text(
                    worktree, ["HEAD", "--"], ignore_whitespace)
                untracked = self._untracked_diff(worktree)
                diff = tracked + untracked
                combined = bool(tracked and untracked)
            elif scope == "branch":
                if base and head:
                    ancestor = self._git(
                        worktree, "merge-base", "--is-ancestor", base, head)
                    if ancestor.returncode == 0:
                        diff = self._git_diff_text(
                            worktree, [base, head, "--"], ignore_whitespace)
                    else:
                        diff = ""
                else:
                    diff = ""
            else:
                base_rev = base or head
                tracked = self._git_diff_text(
                    worktree, [base_rev, "--"], ignore_whitespace) if base_rev else ""
                untracked = self._untracked_diff(worktree)
                diff = tracked + untracked
                combined = bool(tracked and untracked)
            stats = _diff_stats(diff)
            return {
                "ok": True, "runId": run_id, "scope": scope,
                "scopeLabel": {
                    "turn": "本轮改动", "uncommitted": "未提交",
                    "branch": "分支", "commit": "Commit",
                    "commits": "Commits",
                }[scope],
                "branch": public.get("branch") or "",
                "baseBranch": public.get("baseBranch") or "",
                "baseCommit": base,
                "head": head,
                "diff": diff[:300000],
                "diffStat": stats["text"],
                "stats": stats,
                "truncated": len(diff) > 300000,
                "ignoreWhitespace": ignore_whitespace,
                "commits": commits,
                "commit": commit_meta,
                "reviewComments": list(public.get("reviewComments") or []),
                "combined": combined,
            }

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

    @staticmethod
    def _public_comment(comment):
        comment = comment if isinstance(comment, dict) else {}
        try:
            line = max(0, int(comment.get("line") or 0))
        except (TypeError, ValueError):
            line = 0
        try:
            line_end = max(line, int(comment.get("lineEnd") or line))
        except (TypeError, ValueError):
            line_end = line
        mode = _text(comment.get("mode"), 20).lower()
        if mode not in ("queue", "immediate", "interrupt"):
            mode = "immediate"
        delivery_status = _text(comment.get("deliveryStatus"), 24).lower()
        if delivery_status not in (
                "draft", "sending", "queued", "delivering", "delivered",
                "failed", "cancelled"):
            delivery_status = "draft"
        reply_status = _text(comment.get("replyStatus"), 24).lower()
        if reply_status not in ("", "pending", "replied", "failed"):
            reply_status = ""
        target_type = _text(comment.get("targetType"), 20).lower()
        if target_type not in REVIEW_TARGET_TYPES:
            target_type = "worker"
        try:
            attempts = max(0, int(comment.get("attempts") or 0))
        except (TypeError, ValueError):
            attempts = 0
        return {
            "id": _text(comment.get("id"), 80),
            "file": _text(comment.get("file"), 500),
            "line": line,
            "lineEnd": line_end,
            "side": "old" if comment.get("side") == "old" else "new",
            "body": _text(comment.get("body"), 2000),
            "lineContent": str(comment.get("lineContent") or "")[:4000],
            "scope": _text(comment.get("scope"), 20) or "turn",
            "commit": _text(comment.get("commit"), 80),
            "createdAt": _text(comment.get("createdAt"), 80),
            "updatedAt": _text(comment.get("updatedAt"), 80),
            "orchestrationRunId": _text(
                comment.get("orchestrationRunId"), 80),
            "dispatchId": _text(comment.get("dispatchId"), 80),
            "target": _text(comment.get("target"), 80) or "coordinator",
            "targetType": target_type,
            "mode": mode,
            "requestId": _text(comment.get("requestId"), 160),
            "deliveryStatus": delivery_status,
            "messageId": _text(comment.get("messageId"), 80),
            "deliveryAction": _text(comment.get("deliveryAction"), 80),
            "deliveredToDispatchId": _text(
                comment.get("deliveredToDispatchId"), 80),
            "replyStatus": reply_status,
            "replySummary": _text(comment.get("replySummary"), 600),
            "error": _text(comment.get("error") or
                           comment.get("deliveryError"), 1000),
            "sentAt": _text(comment.get("sentAt"), 80),
            "attempts": attempts,
        }

    def _public_run(self, run):
        project_mode = (
            run.get("projectMode")
            if run.get("projectMode") in PROJECT_MODES else "git")
        try:
            readiness_timeout = _validate_readiness_timeout(
                run.get("readinessTimeout", run.get("readyTimeout")))
        except CodeWorkspaceError:
            readiness_timeout = DEFAULT_READINESS_TIMEOUT
        readiness_status = _text(run.get("readinessStatus"), 40).lower()
        if readiness_status not in READINESS_STATUSES:
            readiness_status = (
                "pending" if (run.get("readinessCommand") or
                              run.get("readyCommand")) else "not_configured")
        readiness_ready = (
            bool(run.get("readinessReady")) and readiness_status == "ready")
        readiness_probed = (
            bool(run.get("readinessProbed")) or
            readiness_status in ("ready", "failed", "timeout"))
        return {
            "id": run.get("id"),
            "workspaceId": run.get("workspaceId"),
            "projectMode": project_mode,
            "branch": run.get("branch"),
            "worktree": run.get("worktree"),
            "baseCommit": run.get("baseCommit"),
            "autoReleaseAt": run.get("autoReleaseAt") or "",
            "autoReleaseSeconds": run.get("autoReleaseSeconds"),
            "keepOpen": bool(run.get("keepOpen")),
            "worktreeState": run.get("worktreeState") or (
                "folder" if project_mode == "folder" else "present"),
            "worktreeReleasedAt": run.get("worktreeReleasedAt") or "",
            "worktreeReleasedBy": run.get("worktreeReleasedBy") or "",
            "worktreeRetainReason": run.get("worktreeRetainReason") or "",
            "worktreeRetainDetail": run.get("worktreeRetainDetail") or "",
            "worktreeCheckedAt": run.get("worktreeCheckedAt") or "",
            "branchCleanupState": run.get("branchCleanupState") or "",
            "branchCleanupAt": run.get("branchCleanupAt") or "",
            "branchCleanupBy": run.get("branchCleanupBy") or "",
            "branchCleanupDetail": run.get("branchCleanupDetail") or "",
            "runnerRunId": run.get("runnerRunId") or "",
            "status": run.get("status") or "starting",
            "prompt": run.get("prompt") or "",
            "agentCmd": run.get("agentCmd") or "",
            "testCommand": run.get("testCommand") or "",
            "allowedPaths": [
                _text(item, 500)
                for item in (run.get("allowedPaths")
                             if isinstance(run.get("allowedPaths"), list)
                             else [])
                if _text(item, 500)
            ][:200],
            "executor": run.get("executor") or "cli",
            "providerId": run.get("providerId") or "",
            "provider": run.get("provider") or run.get("providerId") or "",
            "providerAgent": run.get("providerAgent") or "",
            "providerApplied": bool(run.get("providerApplied")),
            "providerSwitched": bool(run.get("providerSwitched")),
            "previousProviderId": run.get("previousProviderId") or "",
            "providerNote": run.get("providerNote") or "",
            "selectionDelivery": run.get("selectionDelivery") or "",
            "requestedProviderId": run.get("requestedProviderId") or "",
            "requestedModel": run.get("requestedModel") or "",
            "requestedEffort": run.get("requestedEffort") or "",
            "handoffTokenBudget": run.get("handoffTokenBudget") or
                                  handoff.DEFAULT_TOKEN_BUDGET,
            "handoff": (
                dict(run.get("handoff"))
                if isinstance(run.get("handoff"), dict) else {}),
            "model": run.get("model") or "",
            "effort": run.get("effort") or "",
            "modelApplied": bool(run.get("modelApplied")),
            "effortApplied": bool(run.get("effortApplied")),
            "ignoredModel": run.get("ignoredModel") or "",
            "ignoredEffort": run.get("ignoredEffort") or "",
            "runtimeOptions": (
                dict(run.get("runtimeOptions"))
                if isinstance(run.get("runtimeOptions"), dict) else {}),
            "modelNote": run.get("modelNote") or "",
            "permission": run.get("permission") or "review",
            "permissionMode": _effective_permission_mode(run),
            "allowEmptyDiff": bool(run.get("allowEmptyDiff")),
            "baseBranch": run.get("baseBranch") or "",
            "worktreeMode": (
                run.get("worktreeMode")
                if run.get("worktreeMode") in WORKTREE_MODES else
                ("folder" if project_mode == "folder" else "new-top-level")),
            "worktreeReused": bool(run.get("worktreeReused")),
            "worktreeIncludeApplied": bool(
                run.get("worktreeIncludeApplied")),
            "worktreeInclude": project_config.summarize_worktree_include(
                run.get("worktreeInclude") or {}),
            "worktreeIncludeError": run.get("worktreeIncludeError") or "",
            "parentWorktree": run.get("parentWorktree") or "",
            "parentDispatchId": run.get("parentDispatchId") or "",
            "missionId": run.get("missionId") or "",
            "taskId": run.get("taskId") or "",
            "parentRunId": run.get("parentRunId") or "",
            "feedback": run.get("feedback") or "",
            "setupCommand": run.get("setupCommand") or "",
            "runCommand": run.get("runCommand") or "",
            "savePolicy": run.get("savePolicy") or "manual",
            "setupMode": run.get("setupMode") or "run",
            "setupKey": run.get("setupKey") or "",
            "setupStatus": run.get("setupStatus") or "not_configured",
            "setupExecuted": bool(run.get("setupExecuted")),
            "setupReused": bool(run.get("setupReused")),
            "setupReusedFromRunId": run.get("setupReusedFromRunId") or "",
            "setupExitCode": run.get("setupExitCode"),
            "setupOutput": run.get("setupOutput") or "",
            "setupError": run.get("setupError") or "",
            "setupLog": run.get("setupLog") or "",
            "setupStartedAt": run.get("setupStartedAt") or "",
            "setupEndedAt": run.get("setupEndedAt") or "",
            "readinessCommand": (
                run.get("readinessCommand") or run.get("readyCommand") or ""),
            "readinessTimeout": readiness_timeout,
            "readinessStatus": readiness_status,
            "readinessReady": readiness_ready,
            "readinessProbed": readiness_probed,
            "readinessExitCode": run.get("readinessExitCode"),
            "readinessOutput": run.get("readinessOutput") or "",
            "readinessError": run.get("readinessError") or "",
            "readinessLog": run.get("readinessLog") or "",
            "readinessStartedAt": run.get("readinessStartedAt") or "",
            "readinessEndedAt": run.get("readinessEndedAt") or "",
            "failedStage": run.get("failedStage") or "",
            "pid": int(run.get("pid") or 0),
            "pidIdentity": run.get("pidStart") or "",
            "pidGroup": int(run.get("pidPgid") or 0),
            "createdAt": run.get("createdAt") or "",
            "startedAt": run.get("startedAt") or "",
            "endedAt": run.get("endedAt") or "",
            "acceptedAt": run.get("acceptedAt") or "",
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
                self._public_comment(comment)
                for comment in (run.get("reviewComments") or [])
                if isinstance(comment, dict)
            ],
        }

    def find_by_runner_run(self, runner_run_id):
        with self.lock:
            changed = False
            for run in self.data["runs"]:
                if run.get("status") in ("starting", "queued", "running"):
                    try:
                        changed = self._reconcile(run) or changed
                    except Exception:
                        pass
            if changed:
                self._save()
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
            if (run.get("projectMode") == "folder" or
                    run.get("worktreeMode") == "folder"):
                raise CodeWorkspaceError(
                    "folder projects run in place and have no Git checkpoint",
                    "folder_mode_unsupported", 409, stage="checkpoint")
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
        """Fork a new run from a checkpoint with a portable handoff."""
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
            feedback = ("" if body.get("feedback") is None
                        else str(body.get("feedback")))
            try:
                budget = handoff.normalize_budget(
                    body.get("handoffTokenBudget")
                    if body.get("handoffTokenBudget") is not None
                    else parent.get("handoffTokenBudget"),
                    handoff.DEFAULT_TOKEN_BUDGET)
            except ValueError as exc:
                raise CodeWorkspaceError(
                    str(exc), "bad_handoff_budget", 400, stage="agent_options")
            portable = handoff.build_code_run_handoff(
                parent, instruction=feedback,
                comments=parent.get("reviewComments") or [],
                budget_tokens=budget)
            handoff_base = (
                ("--- Portable Handoff (compacted) ---\n" +
                 portable["handoffText"] + "\n\n--- Parent Context ---\n" +
                 prompt)
                if portable.get("handoffText") else prompt)
            comments = parent.get("reviewComments") or []
            comment_chars = sum(len(str(row.get("body") or ""))
                                for row in comments
                                if isinstance(row, dict))
            compose_limit = max(
                12000,
                len(portable.get("handoffText") or "") +
                len(feedback) + comment_chars + 500)
            prompt = _compose_prompt(
                handoff_base, feedback, comments, limit=compose_limit)
            parent_provider = _text(parent.get("providerId") or "", 80)
            provider_id = (
                _validate_provider_id(
                    body.get("providerId") or body.get("provider"))
                if ("providerId" in body or "provider" in body)
                else _validate_provider_id(parent_provider))
            provider_changed = bool(
                provider_id and provider_id != parent_provider)
            if "model" in body:
                model = _validate_model(body.get("model"))
            else:
                model = "" if provider_changed else _validate_model(
                    parent.get("model"))
            if "effort" in body:
                effort = _validate_effort(body.get("effort"))
            else:
                effort = "" if provider_changed else _validate_effort(
                    parent.get("effort"))
            new_body = {
                "prompt": prompt,
                "preservePrompt": True,
                "parentRunId": run_id,
                "feedback": feedback,
                "base": snapshot.get("checkpointCommit") or snapshot.get("checkpointRef"),
                "executor": parent.get("executor") or "cli",
                "providerId": provider_id or parent_provider,
                "providerSwitched": provider_changed,
                "previousProviderId": parent_provider,
                "requestedProviderId": provider_id or parent_provider,
                "model": model,
                "effort": effort,
                "requestedModel": model,
                "requestedEffort": effort,
                "agentCmd": parent.get("agentCmd") or "",
                "testCommand": parent.get("testCommand") or "",
                "permission": parent.get("permission") or "review",
                "permissionMode": permission_mode,
                "setupCommand": parent.get("setupCommand") or "",
                "setupMode": parent.get("setupMode") or "run",
                "setupKey": parent.get("setupKey") or "",
                "missionId": parent.get("missionId") or "",
                "taskId": parent.get("taskId") or "",
                "handoffTokenBudget": budget,
                "handoff": handoff.compact(portable, include_text=True),
            }
            new_body.update({key: value for key, value in body.items()
                             if key in ("executor", "providerId", "provider",
                                        "agentCmd",
                                        "testCommand", "permission", "model",
                                        "effort", "setupCommand", "setupMode",
                                        "setupKey") and value is not None})
            created = self.start_run(workspace["id"], new_body,
                                     auto_callback=auto_callback)
            parent["continuedBy"] = created.get("id")
            parent["continuedAt"] = _now()
            self._save()
            return {"run": created, "parentId": run_id,
                    "checkpoint": snapshot.get("checkpointCommit") or "",
                    "handoff": handoff.compact(portable)}

    def add_comment_record(self, run_id, body=None):
        """Attach a line-anchored review comment and return delivery metadata."""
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
        require_selection = (
            _flag(body.get("send")) or _flag(body.get("requireSelection")) or
            "lineEnd" in body)
        if line == 0 and require_selection:
            raise CodeWorkspaceError(
                "select at least one diff line", "empty_selection", 400)
        if line < 0 or line > 1000000:
            raise CodeWorkspaceError("comment line is invalid", "bad_comment", 400)
        try:
            line_end = int(body.get("lineEnd") if body.get("lineEnd") is not None
                           else line)
        except (TypeError, ValueError):
            line_end = -1
        if line_end < line or line_end - line > 1000 or line_end > 1000000:
            raise CodeWorkspaceError(
                "comment line range is invalid", "bad_comment", 400)
        text = _text(body.get("body"), 2000)
        if not text:
            raise CodeWorkspaceError("comment body is required", "bad_comment", 400)
        side = "old" if str(body.get("side") or "") == "old" else "new"
        line_content = str(body.get("lineContent") or "")[:4000]
        raw_scope = _text(body.get("scope"), 20).lower()
        if not raw_scope:
            scope = "turn"
        elif raw_scope == "commits":
            scope = "commit"
        else:
            scope = _normalize_diff_scope(raw_scope)
            if scope == "commits":
                scope = "commit"
        commit = _safe_commit_sha(body.get("commit")) if body.get("commit") else ""
        target = _text(body.get("target"), 80)
        target_type = _text(body.get("targetType"), 20).lower()
        if not target:
            target = _text(body.get("dispatchId"), 80)
        if target == "worker":
            target = _text(body.get("dispatchId"), 80)
        if not target:
            target = "coordinator"
        if target == "coordinator" or target_type == "coordinator":
            target = "coordinator"
            target_type = "coordinator"
        else:
            target_type = "worker"
        mode = _text(body.get("mode"), 20).lower()
        if not mode:
            mode = "immediate"
        if mode not in ("queue", "immediate", "interrupt"):
            raise CodeWorkspaceError(
                "comment mode must be queue, immediate or interrupt",
                "bad_mode", 400)
        request_id = _text(
            body.get("requestId") or body.get("idempotencyKey"), 160)
        delivery_status = _text(body.get("deliveryStatus"), 24).lower()
        if delivery_status not in (
                "draft", "sending", "queued", "delivering", "delivered",
                "failed", "cancelled"):
            delivery_status = "draft"
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            comments = run.get("reviewComments")
            if not isinstance(comments, list):
                comments = []
                run["reviewComments"] = comments
            if request_id:
                existing = next(
                    (comment for comment in comments
                     if isinstance(comment, dict) and
                     comment.get("requestId") == request_id), None)
                if existing:
                    return {
                        "comment": self._public_comment(existing),
                        "run": self._public_run(run),
                        "replayed": True,
                    }
            if len(comments) >= 100:
                raise CodeWorkspaceError("too many review comments", "too_many_comments", 409)
            now = _now()
            comment = {
                "id": "rc-" + uuid.uuid4().hex[:10],
                "file": file_name,
                "line": line,
                "lineEnd": line_end,
                "side": side,
                "body": text,
                "lineContent": line_content,
                "scope": scope,
                "commit": commit,
                "createdAt": now,
                "updatedAt": now,
                "orchestrationRunId": _text(
                    body.get("orchestrationRunId") or body.get("runId"), 80),
                "dispatchId": _text(body.get("dispatchId"), 80),
                "target": target,
                "targetType": target_type,
                "mode": mode,
                "requestId": request_id,
                "deliveryStatus": delivery_status,
                "messageId": "",
                "deliveryAction": "",
                "deliveredToDispatchId": "",
                "replyStatus": "",
                "replySummary": "",
                "error": "",
                "sentAt": "",
                "attempts": 0,
            }
            comments.append(comment)
            run["updatedAt"] = now
            self._save()
            return {
                "comment": self._public_comment(comment),
                "run": self._public_run(run),
                "replayed": False,
            }

    def add_comment(self, run_id, body=None):
        """Backward-compatible add-comment API returning the public run."""
        return self.add_comment_record(run_id, body)["run"]

    def get_comment(self, run_id, comment_id):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            comment = next(
                (row for row in (run.get("reviewComments") or [])
                 if isinstance(row, dict) and row.get("id") == comment_id),
                None)
            return self._public_comment(comment) if comment else None

    def list_comments(self, run_id):
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            return [
                self._public_comment(comment)
                for comment in (run.get("reviewComments") or [])
                if isinstance(comment, dict)
            ]

    def update_comment(self, run_id, comment_id, fields=None):
        allowed = {
            "deliveryStatus", "messageId", "deliveryAction",
            "deliveredToDispatchId", "replyStatus", "replySummary",
            "error", "sentAt", "orchestrationRunId", "dispatchId",
            "target", "targetType", "mode", "attempts", "updatedAt",
        }
        fields = fields if isinstance(fields, dict) else {}
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            comment = next(
                (row for row in (run.get("reviewComments") or [])
                 if isinstance(row, dict) and row.get("id") == comment_id),
                None)
            if not comment:
                raise CodeWorkspaceError("comment not found", "not_found", 404)
            changed = False
            for key, value in fields.items():
                if key not in allowed:
                    continue
                if key == "attempts":
                    try:
                        value = max(0, int(value))
                    except (TypeError, ValueError):
                        continue
                elif key in ("replySummary",):
                    value = _text(value, 600)
                elif key == "error":
                    value = _text(value, 1000)
                else:
                    value = _text(value, 160 if key != "mode" else 20)
                if comment.get(key) != value:
                    comment[key] = value
                    changed = True
            if changed:
                comment["updatedAt"] = _now()
                run["updatedAt"] = _now()
                self._save()
            return self._public_comment(comment)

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

    def mark_folder_accepted(self, run_id):
        """Close an in-place folder run as accepted without touching Git."""
        with self.lock:
            run = self._find_run(run_id)
            if not run:
                raise CodeWorkspaceError("run not found", "not_found", 404)
            folder_mode = (
                run.get("projectMode") == "folder" or
                run.get("worktreeMode") == "folder")
            if not folder_mode:
                raise CodeWorkspaceError(
                    "folder acceptance requires a folder project",
                    "not_folder_project", 409)
            status = str(run.get("status") or "")
            if status not in ("waiting_approval", "done") and not run.get("acceptedAt"):
                raise CodeWorkspaceError(
                    "run is not waiting for approval (status=%s)" % status,
                    "not_waiting_approval", 409)
            if run.get("acceptedAt") and status == "done":
                return self._public_run(run)
            now = _now()
            run["status"] = "done"
            run["acceptedAt"] = run.get("acceptedAt") or now
            run["updatedAt"] = now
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
            if (run.get("projectMode") == "folder" or
                    run.get("worktreeMode") == "folder"):
                raise CodeWorkspaceError(
                    "folder projects are not Git repositories; push is unavailable",
                    "folder_not_git", 409, stage="git_action")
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
            if (run.get("projectMode") == "folder" or
                    run.get("worktreeMode") == "folder"):
                raise CodeWorkspaceError(
                    "folder projects have no Git remote or pull request target",
                    "folder_not_git", 409, stage="git_action")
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
