#!/usr/bin/env python3
"""多仓项目与 Task Folder 后端。

本模块只依赖 Python 3.9 标准库。它把父目录下的多个 Git 子仓与非 Git
成员目录组合为一个项目，并在创建 Task Folder 时为每个 Git 子仓生成同分支
worktree、为非 Git 成员创建符号链接，最后把共享根目录注册为现有 Code
Workspace 的 folder 项目。
"""
from __future__ import annotations

import copy
import datetime
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path
from urllib.parse import urlsplit


STATE_VERSION = 1
MAX_SCAN_MEMBERS = 100
MAX_PROJECT_MEMBERS = 100
MAX_NAME_LENGTH = 80
MAX_BRANCH_LENGTH = 120
MAX_COMMIT_MESSAGE_LENGTH = 500
MAX_DIRTY_FILES = 200
MAX_DIFF_STAT = 4000
MAX_CHANGED_FILES = 200
MAX_FOLDER_DIFF_BYTES = 96 * 1024
MAX_FOLDER_REPO_DIFF_BYTES = 32 * 1024
MAX_PATH_OUTPUT_BYTES = 256 * 1024
MAX_NUMSTAT_OUTPUT_BYTES = 1024 * 1024
MAX_COMMITS = 50
MAX_CHANGE_ITEMS = 200
MAX_PR_TITLE_LENGTH = 160
MAX_PR_BODY_LENGTH = 8000
MAX_PR_URL_LENGTH = 500
MAX_GH_STDOUT_BYTES = 1024 * 1024
MAX_GH_STDERR_BYTES = 16 * 1024
PR_ROLLUP_HISTORY_LIMIT = 100
GIT_TIMEOUT = 30
WORKTREE_TIMEOUT = 60
GH_TIMEOUT = 60
ERROR_TEXT_LIMIT = 300

SKIP_SCAN_NAMES = {"node_modules", "__pycache__"}
MEMBER_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
REMOTE_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
PROJECT_ID_RE = re.compile(r"^mp-[0-9a-f]{32}$")
TASK_FOLDER_ID_RE = re.compile(r"^tf-[0-9a-f]{32}$")
ROLLUP_ID_RE = re.compile(r"^prr-[0-9a-f]{32}$")
COMMIT_SHA_RE = re.compile(r"^[0-9a-fA-F]{40,64}$")
PR_URL_PATH_RE = re.compile(
    r"^/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/([1-9][0-9]{0,11})$")
PR_URL_HOST_RE = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]+")
WHITESPACE_RE = re.compile(r"\s+")
GH_URL_RE = re.compile(r"https://[^\s<>\"']+/pull/[1-9][0-9]{0,11}")

_URL_CREDENTIAL_RE = re.compile(r"(https?://)([^/\s:@]+):([^/\s@]+)@")
_CREDENTIAL_RE = re.compile(
    r"(?i)(?:bearer\s+)[A-Za-z0-9._~+/=-]+|"
    r"(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[baprs])[-_]"
    r"[A-Za-z0-9_-]{6,}|"
    r"(?:token|secret|password|passwd|api[_-]?key|access[_-]?token|"
    r"auth[_-]?token|authorization)\s*[:=]\s*[^\s,;]+"
)


class MultiRepoError(RuntimeError):
    """面向 API 的有界错误，保留稳定 code、状态码与必要细节。"""

    def __init__(self, message, code="bad_request", status=400,
                 details=None, payload=None):
        self.code = str(code or "bad_request")
        self.status = int(status or 400)
        self.details = copy.deepcopy(details) if isinstance(details, dict) else {}
        self.payload = copy.deepcopy(payload) if isinstance(payload, dict) else {}
        super().__init__(redact_text(message, ERROR_TEXT_LIMIT))


def _now():
    return datetime.datetime.now(
        datetime.timezone.utc).replace(microsecond=0).isoformat().replace(
            "+00:00", "Z")


def _credential_replacement(match):
    text = match.group(0)
    if "=" in text:
        return text.split("=", 1)[0] + "=[redacted]"
    if ":" in text:
        return text.split(":", 1)[0] + ": [redacted]"
    return "[redacted]"


def redact_text(value, limit=ERROR_TEXT_LIMIT, tail=False):
    """移除常见凭据形态并截断文本，避免把 token 或环境带入响应。"""
    text = str(value or "").replace("\x00", "")
    text = _URL_CREDENTIAL_RE.sub(r"\1[redacted]@", text)
    text = _CREDENTIAL_RE.sub(_credential_replacement, text)
    text = text.strip()
    if limit and len(text) > limit:
        text = text[-limit:] if tail else text[:limit]
        text = text.strip()
    return text


def _clean_text(value, limit=ERROR_TEXT_LIMIT):
    text = str(value or "").replace("\x00", "")
    text = CONTROL_RE.sub(" ", text)
    text = WHITESPACE_RE.sub(" ", text).strip()
    text = _URL_CREDENTIAL_RE.sub(r"\1[redacted]@", text)
    text = _CREDENTIAL_RE.sub(_credential_replacement, text)
    if limit and len(text) > limit:
        text = text[:limit].rstrip()
    return text


def _clean_diff_text(value, limit=MAX_DIFF_STAT):
    text = str(value or "").replace("\x00", "")
    text = re.sub(r"[\x01-\x08\x0b-\x1f\x7f-\x9f]+", "", text)
    text = _URL_CREDENTIAL_RE.sub(r"\1[redacted]@", text)
    text = _CREDENTIAL_RE.sub(_credential_replacement, text)
    if limit and len(text) > limit:
        text = text[:limit]
    return text.strip()


def _clip_utf8(text, limit):
    """Bound text by UTF-8 bytes while ending at a complete line when possible."""
    raw = str(text or "").encode("utf-8")
    if len(raw) <= limit:
        return str(text or ""), False
    clipped = raw[:max(0, int(limit))].decode("utf-8", errors="ignore")
    newline = clipped.rfind("\n")
    if newline >= 0:
        clipped = clipped[:newline + 1]
    return clipped, True


def _validate_pr_url(value):
    """校验安全的 GitHub PR URL，拒绝非 https、凭据、查询串和片段。"""
    if not isinstance(value, str) or not value:
        raise MultiRepoError(
            "pull request URL must be a safe https URL",
            "unsafe_pr_url", 400)
    if len(value) > MAX_PR_URL_LENGTH:
        raise MultiRepoError(
            "pull request URL is too long", "unsafe_pr_url", 400)
    if (value != value.strip() or CONTROL_RE.search(value) or
            WHITESPACE_RE.search(value) or "\\" in value or
            "?" in value or "#" in value):
        raise MultiRepoError(
            "pull request URL contains unsafe characters",
            "unsafe_pr_url", 400)
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise MultiRepoError(
            "pull request URL is malformed", "unsafe_pr_url", 400)
    if parsed.scheme != "https" or not parsed.netloc or not parsed.hostname:
        raise MultiRepoError(
            "pull request URL must use https with a valid host",
            "unsafe_pr_url", 400)
    if (parsed.username is not None or parsed.password is not None or
            "@" in parsed.netloc):
        raise MultiRepoError(
            "pull request URL must not include credentials",
            "unsafe_pr_url", 400)
    if parsed.query or parsed.fragment:
        raise MultiRepoError(
            "pull request URL must not include a query or fragment",
            "unsafe_pr_url", 400)
    if not PR_URL_HOST_RE.fullmatch(parsed.netloc):
        raise MultiRepoError(
            "pull request URL host is invalid", "unsafe_pr_url", 400)
    if port is not None and not (1 <= port <= 65535):
        raise MultiRepoError(
            "pull request URL port is invalid", "unsafe_pr_url", 400)
    match = PR_URL_PATH_RE.fullmatch(parsed.path)
    if not match:
        raise MultiRepoError(
            "pull request URL must point to /<owner>/<repo>/pull/<number>",
            "unsafe_pr_url", 400)
    owner, repo, _number = match.groups()
    if owner in (".", "..") or repo in (".", ".."):
        raise MultiRepoError(
            "pull request URL repository path is invalid",
            "unsafe_pr_url", 400)
    return value


def _safe_change_path(value):
    """仅保留仓库相对展示路径，绝不把绝对路径或穿越片段返回给前端。"""
    raw = str(value or "").strip()
    if len(raw) >= 2 and raw[0] == raw[-1] == '"':
        raw = raw[1:-1]
    raw = raw.replace("\\", "/")
    raw = raw.replace("\x00", "")
    raw = CONTROL_RE.sub("", raw).strip()
    if not raw or len(raw) > 500:
        return ""
    if raw.startswith("/") or re.match(r"^[A-Za-z]:/", raw):
        return ""
    parts = [part for part in raw.split("/") if part not in ("", ".")]
    if not parts or any(part == ".." for part in parts):
        return ""
    safe = "/".join(parts)
    safe = _URL_CREDENTIAL_RE.sub(r"\1[redacted]@", safe)
    safe = _CREDENTIAL_RE.sub(_credential_replacement, safe)
    return safe[:400]


def _gh_environment():
    """仅为 gh 保留运行所需变量，不转发 provider/GitHub token 环境。"""
    allowed = (
        "HOME", "PATH", "GH_CONFIG_DIR", "XDG_CONFIG_HOME",
        "XDG_CONFIG_DIRS", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
        "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE", "TMPDIR", "LANG", "LC_ALL",
    )
    env = {}
    for key in allowed:
        value = os.environ.get(key)
        if value:
            env[key] = value
    env.setdefault("PATH", os.defpath)
    env.setdefault("HOME", str(Path.home()))
    env.setdefault("LANG", "C")
    env.setdefault("LC_ALL", "C")
    env["GH_PROMPT_DISABLED"] = "1"
    env["GH_NO_UPDATE_NOTIFIER"] = "1"
    env["NO_COLOR"] = "1"
    env["CLICOLOR"] = "0"
    return env


def _kill_process(proc):
    if proc.poll() is not None:
        return
    if os.name != "nt":
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            return
        except (OSError, ProcessLookupError):
            pass
    try:
        proc.kill()
    except OSError:
        pass


def _decode_output(value):
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def _run_gh_command(args, cwd, timeout=GH_TIMEOUT):
    """执行无 shell 的 gh 命令并返回 (ok, stdout, code, error)。"""
    timeout = max(0.05, float(timeout))
    popen_kwargs = {
        "stdin": subprocess.DEVNULL,
        "cwd": str(cwd),
        "env": _gh_environment(),
        "close_fds": True,
    }
    if os.name != "nt":
        popen_kwargs["start_new_session"] = True
    try:
        with tempfile.TemporaryFile() as out_file, \
                tempfile.TemporaryFile() as err_file:
            popen_kwargs["stdout"] = out_file
            popen_kwargs["stderr"] = err_file
            try:
                proc = subprocess.Popen(list(args), **popen_kwargs)
            except OSError:
                return (False, "", "gh_failed",
                        "gh_failed: could not start GitHub CLI")
            try:
                returncode = proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                _kill_process(proc)
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
                return (
                    False, "", "gh_timeout",
                    "gh_timeout: GitHub CLI timed out after %ss" % (
                        int(timeout) if timeout >= 1 else timeout),
                )
            out_file.seek(0)
            raw_out = out_file.read(MAX_GH_STDOUT_BYTES + 1)
            err_file.seek(0)
            raw_err = err_file.read(MAX_GH_STDERR_BYTES)
    except Exception:
        return False, "", "gh_failed", "gh_failed: GitHub CLI execution failed"
    if len(raw_out) > MAX_GH_STDOUT_BYTES:
        return (False, "", "gh_output_too_large",
                "gh_output_too_large: GitHub CLI response exceeded limit")
    stdout = _decode_output(raw_out)
    stderr = _decode_output(raw_err)
    if returncode != 0:
        detail = redact_text(stderr or stdout, ERROR_TEXT_LIMIT, tail=True)
        return (
            False, "", "gh_failed",
            "gh_failed" + (": " + detail if detail else ""),
        )
    return True, stdout, "", ""


def _extract_safe_pr_url(output):
    for match in GH_URL_RE.finditer(str(output or "")):
        candidate = match.group(0).rstrip(".,);]")
        try:
            return _validate_pr_url(candidate)
        except MultiRepoError:
            continue
    return ""


def _safe_git_error(result):
    text = ""
    if result is not None:
        text = (result.stderr or result.stdout or "").strip()
    return redact_text(text, ERROR_TEXT_LIMIT, tail=True)


def _git_env():
    """保留用户 Git 配置与环境，只关闭交互提示并固定输出语言。"""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["LC_ALL"] = "C"
    return env


def _git(cwd, *args, timeout=GIT_TIMEOUT):
    try:
        return subprocess.run(
            ["git", "-C", str(cwd)] + list(args),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            env=_git_env(),
        )
    except subprocess.TimeoutExpired:
        raise MultiRepoError(
            "Git command timed out", "git_timeout", 504,
            details={"timeoutSeconds": timeout})
    except OSError:
        raise MultiRepoError(
            "could not run Git", "git_unavailable", 503)


def _git_bounded(cwd, *args, limit=MAX_FOLDER_REPO_DIFF_BYTES,
                 cut_lines=True, timeout=GIT_TIMEOUT):
    """Run Git with file-backed output so large diffs stay bounded in memory."""
    try:
        with tempfile.TemporaryFile() as stdout_file, \
                tempfile.TemporaryFile() as stderr_file:
            result = subprocess.run(
                ["git", "-C", str(cwd)] + list(args),
                stdout=stdout_file,
                stderr=stderr_file,
                timeout=timeout,
                env=_git_env(),
            )
            stdout_file.seek(0)
            raw = stdout_file.read(max(1, int(limit)) + 1)
            stderr_file.seek(0)
            raw_error = stderr_file.read(ERROR_TEXT_LIMIT * 2 + 1)
    except subprocess.TimeoutExpired:
        raise MultiRepoError(
            "Git command timed out", "git_timeout", 504,
            details={"timeoutSeconds": timeout})
    except OSError:
        raise MultiRepoError(
            "could not run Git", "git_unavailable", 503)
    truncated = len(raw) > max(1, int(limit))
    if truncated:
        raw = raw[:max(1, int(limit))]
        if cut_lines:
            newline = raw.rfind(b"\n")
            if newline >= 0:
                raw = raw[:newline + 1]
            else:
                # A single output line longer than the cap cannot be safely
                # redacted after truncation, so return no partial content.
                raw = b""
    text = raw.decode("utf-8", errors="replace")
    error = redact_text(
        raw_error.decode("utf-8", errors="replace"),
        ERROR_TEXT_LIMIT, tail=True)
    return result.returncode, text, truncated, error


def _require_object(value):
    if not isinstance(value, dict):
        raise MultiRepoError(
            "request body must be an object", "bad_request", 400)
    return value


def _validate_member_name(value):
    if (not isinstance(value, str) or
            not MEMBER_NAME_RE.fullmatch(value) or
            value in (".", "..")):
        raise MultiRepoError(
            "member name must match [A-Za-z0-9._-]{1,80} and not be . or ..",
            "bad_member_name", 400)
    return value


def _validate_remote(value):
    if not isinstance(value, str) or not REMOTE_RE.fullmatch(value):
        raise MultiRepoError(
            "remote must match [A-Za-z0-9_-]{1,80}",
            "bad_remote", 400)
    return value


def _validate_branch(value):
    if not isinstance(value, str):
        raise MultiRepoError("branch must be a string", "bad_branch", 400)
    if not (1 <= len(value) <= MAX_BRANCH_LENGTH):
        raise MultiRepoError(
            "branch must be 1..%d characters" % MAX_BRANCH_LENGTH,
            "bad_branch", 400)
    if (not BRANCH_RE.fullmatch(value) or
            value.startswith(("-", "/", ".")) or
            value.endswith(("/", ".")) or
            ".." in value or
            "@{" in value or
            "//" in value or
            any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127
                for ch in value)):
        raise MultiRepoError(
            "branch name is not safe or valid", "bad_branch", 400)
    return value


def _validate_name(value, fallback, code):
    raw = fallback if value is None else value
    if not isinstance(raw, str):
        raise MultiRepoError("name must be a string", code, 400)
    name = raw.strip()
    if (not name or len(name) > MAX_NAME_LENGTH or
            "\x00" in name or
            any(ord(ch) < 32 or ord(ch) == 127 for ch in name)):
        raise MultiRepoError(
            "name must be 1..%d printable characters" % MAX_NAME_LENGTH,
            code, 400)
    return name


def _validate_project_id(value):
    if not isinstance(value, str) or not PROJECT_ID_RE.fullmatch(value):
        raise MultiRepoError("invalid project id", "bad_id", 400)
    return value


def _validate_task_folder_id(value):
    if not isinstance(value, str) or not TASK_FOLDER_ID_RE.fullmatch(value):
        raise MultiRepoError("invalid Task Folder id", "bad_id", 400)
    return value


def _validate_root(value):
    if not isinstance(value, str) or not value or "\x00" in value:
        raise MultiRepoError("root must be an absolute path", "bad_path", 400)
    path = Path(value)
    if not path.is_absolute():
        raise MultiRepoError("root must be an absolute path", "bad_path", 400)
    try:
        info = os.stat(path)
    except FileNotFoundError:
        raise MultiRepoError("root does not exist", "bad_path", 404)
    except NotADirectoryError:
        raise MultiRepoError(
            "root must be a directory", "root_not_directory", 400)
    except OSError:
        raise MultiRepoError("root is not accessible", "bad_path", 400)
    if not stat.S_ISDIR(info.st_mode):
        raise MultiRepoError(
            "root must be a directory", "root_not_directory", 400)
    resolved = Path(os.path.realpath(path))
    if not resolved.is_dir():
        raise MultiRepoError(
            "root must be a directory", "root_not_directory", 400)
    return resolved


def _has_git_entry(path):
    try:
        info = os.lstat(str(Path(path) / ".git"))
    except OSError:
        return False
    return stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)


def _is_within(root, target):
    try:
        return os.path.commonpath([str(root), str(target)]) == str(root)
    except ValueError:
        return False


def _scan_current_branch(repo):
    try:
        result = _git(repo, "symbolic-ref", "--short", "-q", "HEAD")
    except MultiRepoError:
        return ""
    if result.returncode != 0:
        return ""
    return result.stdout.strip()


def _repo_remotes(repo):
    try:
        result = _git(repo, "remote")
    except MultiRepoError:
        return []
    if result.returncode != 0:
        return []
    return [line.strip() for line in result.stdout.splitlines()
            if line.strip()]


def _scan_first_remote(repo):
    remotes = _repo_remotes(repo)
    return remotes[0] if remotes else ""


def _default_project_remote(repo):
    remotes = _repo_remotes(repo)
    if "origin" in remotes:
        return "origin"
    return remotes[0] if remotes else ""


def _normalize_rollup_result(raw):
    if not isinstance(raw, dict):
        return None
    name = str(raw.get("name") or "")
    kind = str(raw.get("kind") or "")
    if (not MEMBER_NAME_RE.fullmatch(name) or name in (".", "..") or
            kind not in ("git", "dir")):
        return None
    status = str(raw.get("status") or "")
    if status not in ("created", "existing", "failed", "skipped"):
        return None
    result = {
        "name": name,
        "kind": kind,
        "status": status,
        "branch": _clean_text(raw.get("branch"), MAX_BRANCH_LENGTH),
        "head": _clean_text(raw.get("head"), 80),
        "shortHead": _clean_text(raw.get("shortHead"), 20),
        "reason": _clean_text(raw.get("reason"), 80),
        "prState": _clean_text(raw.get("prState"), 40).upper(),
        "error": _clean_text(raw.get("error"), ERROR_TEXT_LIMIT),
    }
    raw_url = raw.get("prUrl")
    if raw_url:
        try:
            result["prUrl"] = _validate_pr_url(raw_url)
        except MultiRepoError:
            result["error"] = redact_text(
                result.get("error") or "unsafe pull request URL discarded",
                ERROR_TEXT_LIMIT)
    return result


def _normalize_pr_rollup(raw):
    if not isinstance(raw, dict):
        return None
    rollup_id = str(raw.get("id") or "")
    folder_id = str(raw.get("taskFolderId") or "")
    if (not ROLLUP_ID_RE.fullmatch(rollup_id) or
            not TASK_FOLDER_ID_RE.fullmatch(folder_id)):
        return None
    branch = str(raw.get("branch") or "")
    try:
        branch = _validate_branch(branch)
    except MultiRepoError:
        return None
    raw_results = raw.get("results")
    if not isinstance(raw_results, list):
        return None
    results = []
    for item in raw_results[:MAX_PROJECT_MEMBERS]:
        normalized = _normalize_rollup_result(item)
        if normalized:
            results.append(normalized)
    return {
        "id": rollup_id,
        "taskFolderId": folder_id,
        "branch": branch,
        "createdAt": _clean_text(raw.get("createdAt"), 80),
        "completedAt": _clean_text(raw.get("completedAt"), 80),
        "results": results,
    }


class MultiRepoStore:
    """多仓项目与 Task Folder 的私有状态存储和 Git 生命周期管理。"""

    def __init__(self, state_dir, code_workspaces=None):
        self.state_dir = Path(state_dir).expanduser().resolve()
        self.file = self.state_dir / "multi-repos.json"
        self.multi_root = self.state_dir / "multi"
        self.code_workspaces = code_workspaces
        self.lock = threading.RLock()
        self._rollup_locks = {}
        self._rollup_locks_guard = threading.Lock()
        self._save_version = 0
        self.data = self._load()

    # ---------------------------------------------------------------- 存储

    def _empty(self):
        return {
            "version": STATE_VERSION,
            "projects": [],
            "taskFolders": [],
            "prRollups": [],
        }

    def _load(self):
        try:
            raw = json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        if raw.get("version") not in (None, STATE_VERSION):
            return self._empty()
        out = self._empty()
        for item in raw.get("projects") or []:
            row = self._normalize_project(item)
            if row:
                out["projects"].append(row)
        for item in raw.get("taskFolders") or []:
            row = self._normalize_task_folder(item)
            if row:
                out["taskFolders"].append(row)
        for item in raw.get("prRollups") or []:
            row = _normalize_pr_rollup(item)
            if row:
                out["prRollups"].append(row)
        if len(out["prRollups"]) > PR_ROLLUP_HISTORY_LIMIT:
            out["prRollups"] = out["prRollups"][-PR_ROLLUP_HISTORY_LIMIT:]
        return out

    def _normalize_project(self, item):
        if not isinstance(item, dict):
            return None
        project_id = str(item.get("id") or "")
        if not PROJECT_ID_RE.fullmatch(project_id):
            return None
        root = str(item.get("root") or "")
        if not root or not os.path.isabs(root):
            return None
        name = str(item.get("name") or "")[:MAX_NAME_LENGTH]
        if not name:
            return None
        members = []
        raw_members = item.get("members")
        if not isinstance(raw_members, list):
            return None
        seen = set()
        for raw in raw_members:
            if not isinstance(raw, dict):
                continue
            member_name = str(raw.get("name") or "")
            path = str(raw.get("path") or "")
            kind = str(raw.get("kind") or "")
            if (not MEMBER_NAME_RE.fullmatch(member_name) or
                    member_name in (".", "..") or
                    member_name in seen or
                    not path or not os.path.isabs(path) or
                    kind not in ("git", "dir")):
                continue
            seen.add(member_name)
            members.append({
                "name": member_name,
                "path": path,
                "kind": kind,
                "baseBranch": str(raw.get("baseBranch") or ""),
                "remote": str(raw.get("remote") or ""),
            })
        if not members:
            return None
        return {
            "id": project_id,
            "name": name,
            "root": root,
            "members": members,
            "createdAt": str(item.get("createdAt") or ""),
            "updatedAt": str(item.get("updatedAt") or ""),
        }

    def _normalize_task_folder(self, item):
        if not isinstance(item, dict):
            return None
        folder_id = str(item.get("id") or "")
        project_id = str(item.get("projectId") or "")
        if (not TASK_FOLDER_ID_RE.fullmatch(folder_id) or
                not PROJECT_ID_RE.fullmatch(project_id)):
            return None
        try:
            branch = _validate_branch(item.get("branch"))
        except MultiRepoError:
            return None
        path = str(item.get("path") or "")
        if not path or not os.path.isabs(path):
            return None
        status = str(item.get("status") or "active")
        if status not in ("active", "released"):
            return None
        raw_members = item.get("members")
        if not isinstance(raw_members, list):
            return None
        members = []
        seen = set()
        for raw in raw_members:
            if not isinstance(raw, dict):
                continue
            name = str(raw.get("name") or "")
            kind = str(raw.get("kind") or "")
            source_path = str(raw.get("sourcePath") or "")
            member_path = str(raw.get("path") or "")
            if (not MEMBER_NAME_RE.fullmatch(name) or
                    name in (".", "..") or name in seen or
                    kind not in ("git", "dir") or
                    not source_path or not os.path.isabs(source_path) or
                    not member_path or not os.path.isabs(member_path)):
                continue
            seen.add(name)
            members.append({
                "name": name,
                "kind": kind,
                "sourcePath": source_path,
                "path": member_path,
                "branch": str(raw.get("branch") or ""),
                "baseBranch": str(raw.get("baseBranch") or ""),
                "baseCommit": str(raw.get("baseCommit") or ""),
                "remote": str(raw.get("remote") or ""),
            })
        if not members:
            return None
        row = {
            "id": folder_id,
            "projectId": project_id,
            "branch": branch,
            "path": path,
            "workspaceId": str(item.get("workspaceId") or ""),
            "status": status,
            "createdAt": str(item.get("createdAt") or ""),
            "updatedAt": str(item.get("updatedAt") or ""),
            "releasedAt": str(item.get("releasedAt") or ""),
            "members": members,
        }
        if item.get("lastCommitAt"):
            row["lastCommitAt"] = str(item.get("lastCommitAt"))
        if item.get("lastCommitMessage"):
            row["lastCommitMessage"] = str(item.get("lastCommitMessage"))
        return row

    def _save(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".multi-repos-", suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            with self.lock:
                if version != self._save_version:
                    try:
                        os.unlink(tmp_name)
                    except OSError:
                        pass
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

    def _find_project_locked(self, project_id):
        for row in self.data["projects"]:
            if row.get("id") == project_id:
                return row
        return None

    def _find_task_folder_locked(self, folder_id):
        for row in self.data["taskFolders"]:
            if row.get("id") == folder_id:
                return row
        return None

    def _rollup_lock(self, folder_id):
        with self._rollup_locks_guard:
            lock = self._rollup_locks.get(folder_id)
            if lock is None:
                lock = threading.Lock()
                self._rollup_locks[folder_id] = lock
            return lock

    # ------------------------------------------------------------- 公开输出

    def _public_member(self, member):
        return {
            "name": member.get("name") or "",
            "kind": member.get("kind") or "",
            "sourcePath": member.get("sourcePath") or "",
            "path": member.get("path") or "",
            "branch": member.get("branch") or "",
            "baseBranch": member.get("baseBranch") or "",
            "baseCommit": member.get("baseCommit") or "",
            "remote": member.get("remote") or "",
        }

    def _public_project_locked(self, row):
        active = sum(
            1 for folder in self.data["taskFolders"]
            if folder.get("projectId") == row.get("id") and
            folder.get("status") == "active")
        return {
            "id": row.get("id") or "",
            "name": row.get("name") or "",
            "root": row.get("root") or "",
            "members": [
                {
                    "name": member.get("name") or "",
                    "path": member.get("path") or "",
                    "kind": member.get("kind") or "",
                    "baseBranch": member.get("baseBranch") or "",
                    "remote": member.get("remote") or "",
                }
                for member in row.get("members") or []
            ],
            "createdAt": row.get("createdAt") or "",
            "updatedAt": row.get("updatedAt") or "",
            "activeTaskFolderCount": active,
        }

    def _public_task_folder(self, row):
        out = {
            "id": row.get("id") or "",
            "projectId": row.get("projectId") or "",
            "branch": row.get("branch") or "",
            "path": row.get("path") or "",
            "workspaceId": row.get("workspaceId") or "",
            "status": row.get("status") or "",
            "createdAt": row.get("createdAt") or "",
            "updatedAt": row.get("updatedAt") or "",
            "releasedAt": row.get("releasedAt") or "",
            "members": [
                self._public_member(member)
                for member in row.get("members") or []
            ],
        }
        if row.get("lastCommitAt"):
            out["lastCommitAt"] = row.get("lastCommitAt")
        if row.get("lastCommitMessage"):
            out["lastCommitMessage"] = row.get("lastCommitMessage")
        return out

    def find_task_folder_by_workspace(self, workspace_id):
        """Return the newest Task Folder registered for a folder workspace."""
        wanted = str(workspace_id or "").strip()
        if not wanted:
            return None
        with self.lock:
            for row in reversed(self.data.get("taskFolders") or []):
                if row.get("workspaceId") == wanted:
                    return self._public_task_folder(copy.deepcopy(row))
        return None

    # --------------------------------------------------------------- 扫描

    def _scan_members(self, root):
        entries = []
        try:
            with os.scandir(root) as iterator:
                for entry in iterator:
                    name = entry.name
                    if name.startswith(".") or name in SKIP_SCAN_NAMES:
                        continue
                    try:
                        if entry.is_symlink():
                            continue
                        if not entry.is_dir(follow_symlinks=False):
                            continue
                    except OSError:
                        continue
                    entries.append((name, Path(os.path.realpath(entry.path))))
        except OSError:
            raise MultiRepoError("could not scan root", "bad_path", 400)
        entries.sort(key=lambda item: item[0])
        result = []
        for name, path in entries[:MAX_SCAN_MEMBERS]:
            if _has_git_entry(path):
                result.append({
                    "name": name,
                    "path": str(path),
                    "kind": "git",
                    "baseBranch": _scan_current_branch(path),
                    "remote": _scan_first_remote(path),
                })
            else:
                result.append({
                    "name": name,
                    "path": str(path),
                    "kind": "dir",
                    "baseBranch": "",
                    "remote": "",
                })
        return result

    def scan(self, body):
        body = _require_object(body)
        root = _validate_root(body.get("root"))
        return {"root": str(root), "members": self._scan_members(root)}

    # --------------------------------------------------------------- 项目

    def _current_base_branch(self, repo):
        current = _scan_current_branch(repo)
        if current:
            return current
        result = _git(repo, "rev-parse", "--abbrev-ref", "HEAD")
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
        return ""

    def _resolve_project_base(self, repo, requested, member_name):
        if requested is None:
            base = self._current_base_branch(repo)
            if base:
                _validate_branch(base)
        else:
            base = _validate_branch(requested)
        if base:
            result = _git(repo, "rev-parse", "--verify", base + "^{commit}")
            if result.returncode == 0 and result.stdout.strip():
                return base
        head = _git(repo, "rev-parse", "--verify", "HEAD^{commit}")
        if head.returncode != 0 or not head.stdout.strip():
            raise MultiRepoError(
                "repository has no commits", "repo_unborn", 409,
                details={"member": member_name})
        raise MultiRepoError(
            "base branch cannot be resolved for %s" % member_name,
            "base_branch_missing", 409,
            details={"member": member_name, "baseBranch": base})

    def _resolve_project_remote(self, repo, requested, member_name):
        if requested is None:
            return _default_project_remote(repo)
        try:
            return _validate_remote(requested)
        except MultiRepoError as exc:
            exc.details.setdefault("member", member_name)
            raise

    def create_project(self, body):
        body = _require_object(body)
        root = _validate_root(body.get("root"))
        name = _validate_name(body.get("name"), root.name, "bad_name")
        raw_members = body.get("members")
        if not isinstance(raw_members, list) or not raw_members:
            raise MultiRepoError(
                "members must be a non-empty array", "members_required", 400)
        if len(raw_members) > MAX_PROJECT_MEMBERS:
            raise MultiRepoError(
                "too many project members", "too_many_members", 400)

        scanned = {row["name"]: row for row in self._scan_members(root)}
        seen = set()
        members = []
        for raw in raw_members:
            if not isinstance(raw, dict):
                raise MultiRepoError(
                    "each member must be an object", "bad_member", 400)
            member_name = _validate_member_name(raw.get("name"))
            if member_name in seen:
                raise MultiRepoError(
                    "duplicate member name: " + member_name,
                    "duplicate_member", 400)
            seen.add(member_name)
            actual = scanned.get(member_name)
            if not actual:
                raise MultiRepoError(
                    "member must be a direct non-symlink child directory "
                    "returned by scan: " + member_name,
                    "member_not_found", 400,
                    details={"member": member_name})
            requested_kind = raw.get("kind")
            if requested_kind is not None:
                if requested_kind not in ("git", "dir"):
                    raise MultiRepoError(
                        "member kind must be git or dir",
                        "bad_kind", 400,
                        details={"member": member_name})
                if requested_kind != actual["kind"]:
                    raise MultiRepoError(
                        "member kind does not match the filesystem",
                        "member_kind_mismatch", 409,
                        details={
                            "member": member_name,
                            "expected": requested_kind,
                            "actual": actual["kind"],
                        })
            source = Path(actual["path"])
            if actual["kind"] == "git":
                base_branch = self._resolve_project_base(
                    source, raw.get("baseBranch"), member_name)
                remote = self._resolve_project_remote(
                    source, raw.get("remote"), member_name)
                members.append({
                    "name": member_name,
                    "path": str(source),
                    "kind": "git",
                    "baseBranch": base_branch,
                    "remote": remote,
                })
            else:
                members.append({
                    "name": member_name,
                    "path": str(source),
                    "kind": "dir",
                    "baseBranch": "",
                    "remote": "",
                })

        now = _now()
        with self.lock:
            project_id = "mp-" + uuid.uuid4().hex
            while self._find_project_locked(project_id):
                project_id = "mp-" + uuid.uuid4().hex
            row = {
                "id": project_id,
                "name": name,
                "root": str(root),
                "members": members,
                "createdAt": now,
                "updatedAt": now,
            }
            self.data["projects"].append(row)
            try:
                self._save()
            except Exception as exc:
                self.data["projects"].remove(row)
                raise MultiRepoError(
                    "could not save multi-repo project: " +
                    redact_text(str(exc)),
                    "state_write_failed", 500)
            return {"project": self._public_project_locked(row)}

    def list_projects(self):
        with self.lock:
            rows = [
                self._public_project_locked(row)
                for row in self.data["projects"]
            ]
        rows.sort(
            key=lambda row: (row.get("createdAt") or "", row.get("id") or ""),
            reverse=True)
        return {"projects": rows}

    def get_project(self, project_id):
        _validate_project_id(project_id)
        with self.lock:
            row = self._find_project_locked(project_id)
            if not row:
                raise MultiRepoError(
                    "project not found", "not_found", 404)
            return {"project": self._public_project_locked(row)}

    def delete_project(self, project_id):
        _validate_project_id(project_id)
        with self.lock:
            row = self._find_project_locked(project_id)
            if not row:
                raise MultiRepoError(
                    "project not found", "not_found", 404)
            active = [
                folder.get("id") for folder in self.data["taskFolders"]
                if folder.get("projectId") == project_id and
                folder.get("status") == "active"
            ]
            if active:
                raise MultiRepoError(
                    "project still has active Task Folders",
                    "project_has_active_task_folders", 409,
                    details={"activeTaskFolderIds": active})
            public = self._public_project_locked(row)
            index = self.data["projects"].index(row)
            self.data["projects"].pop(index)
            try:
                self._save()
            except Exception as exc:
                self.data["projects"].insert(index, row)
                raise MultiRepoError(
                    "could not save multi-repo project deletion: " +
                    redact_text(str(exc)),
                    "state_write_failed", 500)
            return {"ok": True, "project": public}

    # ---------------------------------------------------------- Task Folder

    def _managed_root(self, project_id, folder_id):
        return self.multi_root / project_id / folder_id

    def _verified_task_root(self, row):
        expected = self._managed_root(
            row.get("projectId") or "", row.get("id") or "")
        stored = str(row.get("path") or "")
        if (not stored or not os.path.isabs(stored) or
                os.path.normpath(stored) != str(expected)):
            raise MultiRepoError(
                "Task Folder path does not match managed state",
                "corrupt_state", 500)
        if (os.path.islink(self.multi_root) or
                os.path.islink(expected.parent) or
                os.path.islink(expected)):
            raise MultiRepoError(
                "Task Folder managed path must not contain symlinks",
                "unsafe_task_folder", 409)
        if os.path.lexists(expected) and not expected.is_dir():
            raise MultiRepoError(
                "Task Folder root is not a directory",
                "unsafe_task_folder", 409)
        return expected

    def _ensure_managed_project_dir(self, project_id):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        if (os.path.islink(self.multi_root) or
                (os.path.lexists(self.multi_root) and
                 not self.multi_root.is_dir())):
            raise MultiRepoError(
                "managed multi-repo directory must not be a symlink",
                "unsafe_task_folder", 409)
        self._ensure_private_dir(self.multi_root)
        project_dir = self.multi_root / project_id
        if (os.path.islink(project_dir) or
                (os.path.lexists(project_dir) and
                 not project_dir.is_dir())):
            raise MultiRepoError(
                "managed project directory must not be a symlink",
                "unsafe_task_folder", 409)
        self._ensure_private_dir(project_dir)
        if (not _is_within(self.state_dir, self.multi_root) or
                not _is_within(self.multi_root, project_dir)):
            raise MultiRepoError(
                "managed Task Folder path escaped state directory",
                "unsafe_task_folder", 409)
        return project_dir

    def _validated_member_targets(self, row, root):
        targets = {}
        for member in row.get("members") or []:
            name = member.get("name") or ""
            expected = root / name
            stored = str(member.get("path") or "")
            if os.path.normpath(stored) != str(expected):
                raise MultiRepoError(
                    "Task Folder member path does not match managed state",
                    "corrupt_state", 500)
            targets[name] = expected
        return targets

    def _validate_project_sources(self, project):
        root = Path(project.get("root") or "")
        if not os.path.isabs(str(root)):
            raise MultiRepoError(
                "project root is invalid", "corrupt_state", 500)
        if not root.exists() or not root.is_dir():
            raise MultiRepoError(
                "project root is missing", "project_root_missing", 409)
        root_real = Path(os.path.realpath(root))
        if root_real != root:
            raise MultiRepoError(
                "project root changed unexpectedly",
                "project_root_missing", 409)
        sources = {}
        for member in project.get("members") or []:
            name = member.get("name") or ""
            lexical = root / name
            if not os.path.lexists(lexical):
                raise MultiRepoError(
                    "project member is missing: " + name,
                    "member_missing", 409,
                    details={"member": name})
            if os.path.islink(lexical):
                target = Path(os.path.realpath(lexical))
                if not _is_within(root_real, target):
                    raise MultiRepoError(
                        "member symlink points outside project root",
                        "member_symlink_outside_root", 400,
                        details={"member": name})
                raise MultiRepoError(
                    "project member changed to a symlink",
                    "member_changed", 409,
                    details={"member": name})
            if not lexical.is_dir():
                raise MultiRepoError(
                    "project member is not a directory: " + name,
                    "member_missing", 409,
                    details={"member": name})
            source = Path(os.path.realpath(lexical))
            if source.parent != root_real:
                raise MultiRepoError(
                    "project member escaped its root",
                    "bad_member", 400,
                    details={"member": name})
            if str(source) != str(member.get("path") or ""):
                raise MultiRepoError(
                    "project member path changed unexpectedly: " + name,
                    "member_changed", 409,
                    details={"member": name})
            actual_kind = "git" if _has_git_entry(source) else "dir"
            if actual_kind != member.get("kind"):
                raise MultiRepoError(
                    "project member kind changed unexpectedly: " + name,
                    "member_kind_mismatch", 409,
                    details={"member": name, "actual": actual_kind})
            sources[name] = source
        return sources

    def _git_check_branch(self, repo, branch):
        result = _git(repo, "check-ref-format", "--branch", branch)
        if result.returncode != 0:
            raise MultiRepoError(
                "branch name was rejected by Git", "bad_branch", 400,
                details={"error": _safe_git_error(result)})

    def _branch_in_use(self, repo, branch, member_name):
        result = _git(repo, "worktree", "list", "--porcelain")
        if result.returncode != 0:
            raise MultiRepoError(
                "could not inspect existing worktrees",
                "git_failed", 502,
                details={
                    "member": member_name,
                    "error": _safe_git_error(result),
                })
        target = "refs/heads/" + branch
        for line in result.stdout.splitlines():
            if line.startswith("branch ") and line[7:].strip() == target:
                return True
        return False

    def _branch_exists(self, repo, branch, member_name):
        result = _git(
            repo, "show-ref", "--verify", "--quiet", "refs/heads/" + branch)
        if result.returncode == 0:
            return True
        if result.returncode == 1:
            return False
        raise MultiRepoError(
            "could not verify branch state", "git_failed", 502,
            details={
                "member": member_name,
                "error": _safe_git_error(result),
            })

    def _resolve_base_commit(self, repo, base_branch, member_name):
        result = _git(
            repo, "rev-parse", "--verify", base_branch + "^{commit}")
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
        raise MultiRepoError(
            "base branch cannot be resolved for %s" % member_name,
            "base_branch_missing", 409,
            details={"member": member_name, "baseBranch": base_branch})

    def _rollback_created(self, created_worktrees, created_symlinks, root):
        errors = []
        for entry in reversed(created_worktrees or []):
            repo = Path(entry["repo"])
            target = Path(entry["path"])
            branch = entry["branch"]
            name = entry["name"]
            if os.path.lexists(target):
                try:
                    result = _git(
                        repo, "worktree", "remove", "--force", str(target),
                        timeout=WORKTREE_TIMEOUT)
                except MultiRepoError as exc:
                    result = None
                    errors.append(
                        "worktree cleanup %s: %s" % (name, str(exc)))
                if result is not None and result.returncode != 0 and \
                        os.path.lexists(target):
                    detail = _safe_git_error(result)
                    if target.is_dir() and not target.is_symlink():
                        try:
                            os.rmdir(target)
                        except OSError:
                            pass
                    if os.path.lexists(target):
                        errors.append(
                            "worktree cleanup %s: %s" % (name, detail))
            try:
                exists = _git(
                    repo, "show-ref", "--verify", "--quiet",
                    "refs/heads/" + branch)
            except MultiRepoError as exc:
                exists = None
                errors.append("branch check %s: %s" % (name, str(exc)))
            if exists is not None and exists.returncode == 0:
                try:
                    removed_branch = _git(repo, "branch", "-D", branch)
                except MultiRepoError as exc:
                    errors.append(
                        "branch cleanup %s: %s" % (name, str(exc)))
                else:
                    if removed_branch.returncode != 0:
                        errors.append(
                            "branch cleanup %s: %s" % (
                                name, _safe_git_error(removed_branch)))
        for entry in reversed(created_symlinks or []):
            path = Path(entry["path"])
            expected_target = entry["sourcePath"]
            if os.path.islink(path):
                try:
                    if os.readlink(path) != expected_target:
                        errors.append(
                            "symlink changed before cleanup: " + entry["name"])
                    else:
                        os.unlink(path)
                except OSError as exc:
                    errors.append(
                        "symlink cleanup %s: %s" % (
                            entry["name"], redact_text(str(exc))))
            elif os.path.lexists(path):
                errors.append(
                    "unexpected path retained during cleanup: " + entry["name"])
        if os.path.lexists(root):
            try:
                os.rmdir(root)
            except OSError as exc:
                retained = False
                try:
                    retained = bool(next(root.iterdir(), None))
                except OSError:
                    retained = True
                errors.append(
                    "Task Folder root retained%s: %s" % (
                        " with unexpected files" if retained else "",
                        redact_text(str(exc), 200)))
        return errors

    def _ensure_private_dir(self, path):
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(path, 0o700)
        except OSError:
            pass

    def create_task_folder(self, project_id, body):
        _validate_project_id(project_id)
        body = _require_object(body)
        branch = _validate_branch(body.get("branch"))
        if not self.code_workspaces:
            raise MultiRepoError(
                "Code Workspace is not available",
                "no_code_workspace", 503)

        with self.lock:
            project = self._find_project_locked(project_id)
            if not project:
                raise MultiRepoError(
                    "project not found", "not_found", 404)
            for folder in self.data["taskFolders"]:
                if (folder.get("projectId") == project_id and
                        folder.get("status") == "active" and
                        folder.get("branch") == branch):
                    raise MultiRepoError(
                        "an active Task Folder already uses this branch",
                        "task_folder_exists", 409,
                        details={
                            "projectId": project_id,
                            "branch": branch,
                        })
            sources = self._validate_project_sources(project)
            if body.get("name") is not None:
                _validate_name(body.get("name"), "", "bad_name")
            workspace_name = "%s · %s" % (
                project.get("name") or "", branch)

            first_git = next(
                (sources[m["name"]] for m in project["members"]
                 if m.get("kind") == "git"), None)
            if first_git is not None:
                self._git_check_branch(first_git, branch)

            rolled_back = False
            try:
                self._ensure_managed_project_dir(project_id)
                folder_id = ""
                root = None
                for _ in range(20):
                    candidate_id = "tf-" + uuid.uuid4().hex
                    if self._find_task_folder_locked(candidate_id):
                        continue
                    candidate_root = self._managed_root(
                        project_id, candidate_id)
                    try:
                        os.mkdir(candidate_root, 0o700)
                    except FileExistsError:
                        continue
                    try:
                        os.chmod(candidate_root, 0o700)
                    except OSError:
                        pass
                    folder_id = candidate_id
                    root = candidate_root
                    break
            except OSError as exc:
                raise MultiRepoError(
                    "could not prepare Task Folder directory",
                    "task_folder_create_failed", 502,
                    details={"error": redact_text(str(exc), 300)})
            if root is None:
                raise MultiRepoError(
                    "could not allocate a unique Task Folder path",
                    "task_folder_path_exists", 409)

            created_worktrees = []
            created_symlinks = []
            member_rows = []
            try:
                for member in project["members"]:
                    name = member["name"]
                    source = sources[name]
                    target = root / name
                    if (target.parent.resolve() != root.resolve() or
                            not _is_within(root.resolve(), target.resolve()
                                           if target.exists()
                                           else target)):
                        raise MultiRepoError(
                            "Task Folder member escaped its root",
                            "bad_member", 400,
                            details={"member": name})
                    if member["kind"] == "git":
                        if self._branch_in_use(source, branch, name):
                            raise MultiRepoError(
                                "branch is already checked out for %s" % name,
                                "branch_in_use", 409,
                                details={"member": name, "branch": branch})
                        if self._branch_exists(source, branch, name):
                            raise MultiRepoError(
                                "branch already exists for %s" % name,
                                "branch_exists", 409,
                                details={"member": name, "branch": branch})
                        base_branch = member.get("baseBranch") or ""
                        base_commit = self._resolve_base_commit(
                            source, base_branch, name)
                        attempt = {
                            "name": name,
                            "repo": str(source),
                            "path": str(target),
                            "branch": branch,
                        }
                        created_worktrees.append(attempt)
                        try:
                            result = _git(
                                source, "worktree", "add", "-b", branch,
                                str(target), base_branch,
                                timeout=WORKTREE_TIMEOUT)
                        except MultiRepoError as exc:
                            raise MultiRepoError(
                                "could not create worktree for %s: %s" % (
                                    name, str(exc)),
                                "worktree_create_failed", 502,
                                details={"member": name})
                        if result.returncode != 0:
                            raise MultiRepoError(
                                "could not create worktree for %s: %s" % (
                                    name, _safe_git_error(result)),
                                "worktree_create_failed", 502,
                                details={
                                    "member": name,
                                    "error": _safe_git_error(result),
                                })
                        if (not target.is_dir() or target.is_symlink() or
                                not os.path.lexists(target / ".git")):
                            raise MultiRepoError(
                                "worktree was not created for %s" % name,
                                "worktree_create_failed", 502,
                                details={"member": name})
                        member_rows.append({
                            "name": name,
                            "kind": "git",
                            "sourcePath": str(source),
                            "path": str(target),
                            "branch": branch,
                            "baseBranch": base_branch,
                            "baseCommit": base_commit,
                            "remote": member.get("remote") or "",
                        })
                    else:
                        if os.path.lexists(target):
                            raise MultiRepoError(
                                "member target already exists: " + name,
                                "task_folder_path_exists", 409,
                                details={"member": name})
                        os.symlink(str(source), str(target))
                        created_symlinks.append({
                            "name": name,
                            "path": str(target),
                            "sourcePath": str(source),
                        })
                        member_rows.append({
                            "name": name,
                            "kind": "dir",
                            "sourcePath": str(source),
                            "path": str(target),
                            "branch": "",
                            "baseBranch": "",
                            "baseCommit": "",
                            "remote": "",
                        })

                try:
                    workspace = self.code_workspaces.add_workspace(
                        str(root),
                        name=workspace_name,
                        project_mode="folder",
                    )
                except Exception as exc:
                    raise MultiRepoError(
                        "could not attach Task Folder to Code Workspace: " +
                        redact_text(str(exc), 300),
                        "workspace_attach_failed", 502)
                if (not isinstance(workspace, dict) or
                        not workspace.get("id")):
                    raise MultiRepoError(
                        "Code Workspace returned an invalid workspace",
                        "workspace_attach_failed", 502)

                now = _now()
                row = {
                    "id": folder_id,
                    "projectId": project_id,
                    "branch": branch,
                    "path": str(root),
                    "workspaceId": str(workspace.get("id") or ""),
                    "status": "active",
                    "createdAt": now,
                    "updatedAt": now,
                    "releasedAt": "",
                    "members": member_rows,
                }
                self.data["taskFolders"].append(row)
                try:
                    self._save()
                except Exception as exc:
                    self.data["taskFolders"].remove(row)
                    rollback_errors = self._rollback_created(
                        created_worktrees, created_symlinks, root)
                    rolled_back = True
                    created_worktrees = []
                    created_symlinks = []
                    raise MultiRepoError(
                        "could not save Task Folder: " +
                        redact_text(str(exc)),
                        "state_write_failed", 500,
                        details={"rollbackErrors": rollback_errors})
                return {
                    "taskFolder": self._public_task_folder(row),
                    "workspace": workspace,
                }
            except MultiRepoError as exc:
                rollback_errors = []
                if not rolled_back:
                    rollback_errors = self._rollback_created(
                        created_worktrees, created_symlinks, root)
                if rollback_errors:
                    existing = exc.details.get("rollbackErrors")
                    merged = list(existing) if isinstance(existing, list) else []
                    merged.extend(rollback_errors)
                    exc.details["rollbackErrors"] = merged
                raise
            except Exception as exc:
                rollback_errors = []
                if not rolled_back:
                    rollback_errors = self._rollback_created(
                        created_worktrees, created_symlinks, root)
                raise MultiRepoError(
                    "could not create Task Folder: " +
                    redact_text(str(exc)),
                    "task_folder_create_failed", 502,
                    details={"rollbackErrors": rollback_errors})

    def list_task_folders(self, project_id):
        _validate_project_id(project_id)
        with self.lock:
            if not self._find_project_locked(project_id):
                raise MultiRepoError(
                    "project not found", "not_found", 404)
            rows = [
                self._public_task_folder(row)
                for row in self.data["taskFolders"]
                if row.get("projectId") == project_id
            ]
        rows.sort(
            key=lambda row: (row.get("createdAt") or "", row.get("id") or ""),
            reverse=True)
        return {"taskFolders": rows}

    # ------------------------------------------------------------- Inspect

    def _inspect_record(self, row):
        root = self._verified_task_root(row)
        targets = self._validated_member_targets(row, root)
        members = []
        internal = {}
        for member in row.get("members") or []:
            name = member["name"]
            kind = member["kind"]
            path = targets[name]
            item = {
                "name": name,
                "kind": kind,
                "path": str(path),
                "branch": member.get("branch") or "",
                "baseBranch": member.get("baseBranch") or "",
                "baseCommit": member.get("baseCommit") or "",
                "exists": False,
                "dirty": False,
                "dirtyFiles": [],
                "status": "missing",
            }
            meta = {}
            if kind == "dir":
                linked = os.path.islink(path) and os.path.exists(path)
                item["exists"] = bool(linked)
                item["status"] = "linked" if linked else "missing"
                members.append(item)
                internal[name] = meta
                continue

            if (os.path.islink(path) or not os.path.isdir(path) or
                    not os.path.lexists(path / ".git")):
                members.append(item)
                internal[name] = {"missing": True}
                continue

            item["exists"] = True
            item["status"] = "worktree"
            meta["missing"] = False

            status_result = _git(path, "status", "--porcelain=v1", "-b")
            if status_result.returncode != 0:
                item["dirty"] = True
                meta["gitError"] = _safe_git_error(status_result)
            else:
                dirty_files = []
                for line in status_result.stdout.splitlines():
                    if not line or line.startswith("## "):
                        continue
                    if len(line) >= 3:
                        dirty_files.append(line[3:])
                    else:
                        dirty_files.append(line)
                item["dirty"] = bool(dirty_files)
                item["dirtyFiles"] = dirty_files[:MAX_DIRTY_FILES]

            head_result = _git(path, "rev-parse", "--short", "HEAD")
            item["head"] = (
                head_result.stdout.strip()
                if head_result.returncode == 0 else "")
            full_head = _git(path, "rev-parse", "HEAD")
            if full_head.returncode == 0:
                meta["headFull"] = full_head.stdout.strip()

            base_commit = item["baseCommit"]
            if base_commit:
                ahead_result = _git(
                    path, "rev-list", "--count", base_commit + "..HEAD")
                if ahead_result.returncode == 0:
                    try:
                        item["ahead"] = max(0, int(ahead_result.stdout.strip()))
                    except (TypeError, ValueError):
                        item["ahead"] = 0
                        meta["gitError"] = "could not parse ahead count"
                else:
                    meta["gitError"] = _safe_git_error(ahead_result)
                stat_result = _git(path, "diff", "--stat", base_commit)
                if stat_result.returncode == 0:
                    item["diffStat"] = redact_text(
                        stat_result.stdout.strip(), MAX_DIFF_STAT)
                else:
                    fallback = _git(path, "diff", "--stat")
                    if fallback.returncode == 0:
                        item["diffStat"] = redact_text(
                            fallback.stdout.strip(), MAX_DIFF_STAT)
            else:
                item["ahead"] = 0
                item["diffStat"] = ""
            members.append(item)
            internal[name] = meta

        clean = all(
            item.get("status") != "missing" and not item.get("dirty")
            for item in members)
        inspect = {
            "taskFolderId": row.get("id") or "",
            "branch": row.get("branch") or "",
            "path": str(root),
            "clean": bool(clean),
            "members": members,
        }
        return inspect, internal

    def get_task_folder(self, folder_id):
        _validate_task_folder_id(folder_id)
        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            snapshot = copy.deepcopy(row)
        inspect, _internal = self._inspect_record(snapshot)
        return {
            "taskFolder": self._public_task_folder(snapshot),
            "inspect": inspect,
            "runs": self._runs_for_task_folder(snapshot),
        }

    def _runs_for_task_folder(self, row):
        workspace_id = str(row.get("workspaceId") or "")
        if not workspace_id or not self.code_workspaces:
            return []
        try:
            runs = self.code_workspaces.list_runs(
                workspace_id, reconcile=False)
        except Exception:
            return []
        rows = []
        for run in (runs or [])[:50]:
            if not isinstance(run, dict):
                continue
            rows.append({
                "id": str(run.get("id") or ""),
                "status": str(run.get("status") or ""),
                "projectMode": str(run.get("projectMode") or ""),
                "worktreeMode": str(run.get("worktreeMode") or ""),
                "runnerRunId": str(run.get("runnerRunId") or ""),
                "createdAt": str(run.get("createdAt") or ""),
                "endedAt": str(run.get("endedAt") or ""),
            })
        return rows

    def get_task_folder_diff(self, folder_id):
        """Return a bounded, read-only diff view across every Task Folder member."""
        _validate_task_folder_id(folder_id)
        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            snapshot = copy.deepcopy(row)
        inspect, _internal = self._inspect_record(snapshot)
        inspect_by_name = {
            item.get("name"): item for item in inspect.get("members") or []
        }
        members = []
        aggregate_parts = []
        aggregate_size = 0
        aggregate_truncated = False
        summary = {
            "total": 0,
            "git": 0,
            "dir": 0,
            "dirty": 0,
            "missing": 0,
            "commits": 0,
            "changedFiles": 0,
            "additions": 0,
            "deletions": 0,
            "binary": 0,
            "diffBytes": 0,
            "diffTruncated": False,
            "changedFilesTruncated": False,
        }
        for member in snapshot.get("members") or []:
            name = member.get("name") or ""
            kind = member.get("kind") or "dir"
            inspected = inspect_by_name.get(name) or {}
            path = str(inspected.get("path") or member.get("path") or "")
            item = {
                "name": name,
                "kind": kind,
                "path": path,
                "status": inspected.get("status") or "missing",
                "exists": bool(inspected.get("exists")),
                "branch": inspected.get("branch") or "",
                "baseBranch": member.get("baseBranch") or "",
                "baseCommit": member.get("baseCommit") or "",
                "head": inspected.get("head") or "",
                "ahead": max(0, int(inspected.get("ahead") or 0)),
                "dirty": bool(inspected.get("dirty")),
                "dirtyFiles": [],
                "changedFiles": [],
                "trackedChangedFiles": [],
                "untrackedFiles": [],
                "changedFilesTruncated": False,
                "changedFilesIgnored": 0,
                "diffStat": "",
                "stats": {
                    "files": 0,
                    "additions": 0,
                    "deletions": 0,
                    "binary": 0,
                    "ignoredPaths": 0,
                    "truncated": False,
                },
                "diff": "",
                "diffTruncated": False,
                "error": "",
            }
            for raw_path in inspected.get("dirtyFiles") or []:
                safe_path = _safe_change_path(raw_path)
                if safe_path and len(item["dirtyFiles"]) < MAX_DIRTY_FILES:
                    item["dirtyFiles"].append(safe_path)

            if kind == "git" and item["exists"] and item["status"] != "missing":
                repo_path = Path(path)
                current_branch = _scan_current_branch(repo_path)
                if current_branch:
                    item["branch"] = current_branch
                change_stats = self._member_change_stats(
                    repo_path, item["baseCommit"])
                changed = self._member_changed_files(
                    repo_path, item["baseCommit"], item["dirtyFiles"])
                diff_result = self._member_diff_text(
                    repo_path, item["baseCommit"])
                item["stats"] = {
                    "files": int(change_stats.get("files") or 0),
                    "additions": int(change_stats.get("additions") or 0),
                    "deletions": int(change_stats.get("deletions") or 0),
                    "binary": int(change_stats.get("binary") or 0),
                    "ignoredPaths": int(
                        change_stats.get("ignoredPaths") or 0) +
                        int(changed.get("ignoredPaths") or 0),
                    "truncated": bool(
                        change_stats.get("truncated") or
                        changed.get("truncated")),
                }
                item["diffStat"] = str(
                    change_stats.get("diffStat") or
                    inspected.get("diffStat") or "")
                item["changedFiles"] = list(changed.get("paths") or [])
                item["trackedChangedFiles"] = list(
                    changed.get("tracked") or [])
                item["untrackedFiles"] = list(
                    changed.get("untracked") or [])
                item["changedFilesTruncated"] = bool(
                    changed.get("truncated"))
                item["changedFilesIgnored"] = int(
                    changed.get("ignoredPaths") or 0)
                item["diff"] = diff_result.get("text") or ""
                item["diffTruncated"] = bool(diff_result.get("truncated"))
                item["error"] = diff_result.get("error") or ""
                if item["diff"]:
                    header = "=== %s (%s) ===\n" % (
                        name, item["branch"] or "detached")
                    part = header + item["diff"]
                    if not part.endswith("\n"):
                        part += "\n"
                    remaining = MAX_FOLDER_DIFF_BYTES - aggregate_size
                    if remaining <= 0:
                        aggregate_truncated = True
                    else:
                        if len(part.encode("utf-8")) > remaining:
                            raw_part = part.encode("utf-8")[:remaining]
                            part = raw_part.decode(
                                "utf-8", errors="ignore")
                            aggregate_truncated = True
                            item["diffTruncated"] = True
                        aggregate_parts.append(part)
                        aggregate_size += len(part.encode("utf-8"))
            if item["diffTruncated"]:
                summary["diffTruncated"] = True
            if item["changedFilesTruncated"]:
                summary["changedFilesTruncated"] = True

            summary["total"] += 1
            if kind == "git":
                summary["git"] += 1
            else:
                summary["dir"] += 1
            if item["dirty"]:
                summary["dirty"] += 1
            if item["status"] == "missing":
                summary["missing"] += 1
            summary["commits"] += item["ahead"]
            summary["changedFiles"] += len(item["changedFiles"])
            summary["additions"] += item["stats"]["additions"]
            summary["deletions"] += item["stats"]["deletions"]
            summary["binary"] += item["stats"]["binary"]
            members.append(item)

        aggregate = _clean_diff_text("".join(aggregate_parts), 0)
        aggregate, clipped = _clip_utf8(
            aggregate, MAX_FOLDER_DIFF_BYTES)
        if clipped:
            aggregate_truncated = True
        summary["diffBytes"] = len(aggregate.encode("utf-8"))
        summary["diffTruncated"] = bool(
            summary["diffTruncated"] or aggregate_truncated)
        return {
            "ok": True,
            "taskFolderId": snapshot.get("id") or "",
            "projectId": snapshot.get("projectId") or "",
            "branch": snapshot.get("branch") or "",
            "path": str(inspect.get("path") or snapshot.get("path") or ""),
            "status": snapshot.get("status") or "",
            "releasedAt": snapshot.get("releasedAt") or "",
            "clean": bool(inspect.get("clean")),
            "summary": summary,
            "members": members,
            "diff": aggregate,
            "diffTruncated": bool(summary["diffTruncated"]),
            "changedFilesTruncated": bool(
                summary["changedFilesTruncated"]),
            "runs": self._runs_for_task_folder(snapshot),
            "limits": {
                "changedFilesPerRepo": MAX_CHANGED_FILES,
                "diffBytesTotal": MAX_FOLDER_DIFF_BYTES,
                "diffBytesPerRepo": MAX_FOLDER_REPO_DIFF_BYTES,
            },
        }

    # ---------------------------------------------------------- PR rollup

    def _valid_commit(self, value):
        text = str(value or "").strip()
        return text if COMMIT_SHA_RE.fullmatch(text) else ""

    def _member_changed_files(self, repo_path, base_commit, dirty_files=None):
        """Collect sanitized changed paths without reading untracked contents."""
        result = {
            "paths": [],
            "tracked": [],
            "untracked": [],
            "ignoredPaths": 0,
            "truncated": False,
        }
        seen = set()

        def add_path(raw, bucket):
            safe = _safe_change_path(raw)
            if not safe:
                result["ignoredPaths"] += 1
                return
            if safe in seen:
                return
            if len(result["paths"]) >= MAX_CHANGED_FILES:
                result["truncated"] = True
                return
            seen.add(safe)
            result["paths"].append(safe)
            if bucket == "untracked":
                result["untracked"].append(safe)
            else:
                result["tracked"].append(safe)

        base = self._valid_commit(base_commit)
        if base:
            code, output, truncated, _error = _git_bounded(
                repo_path, "diff", "--no-ext-diff", "--no-color",
                "--name-only", "-z", base, "--",
                limit=MAX_PATH_OUTPUT_BYTES, cut_lines=False)
            if code in (0, 1):
                result["truncated"] = bool(
                    result["truncated"] or truncated)
                parts = output.split("\x00")
                if truncated and parts and parts[-1]:
                    parts = parts[:-1]
                for raw in parts:
                    if raw:
                        add_path(raw, "tracked")
        code, output, truncated, _error = _git_bounded(
            repo_path, "ls-files", "--others", "--exclude-standard", "-z",
            limit=MAX_PATH_OUTPUT_BYTES, cut_lines=False)
        if code == 0:
            result["truncated"] = bool(result["truncated"] or truncated)
            parts = output.split("\x00")
            if truncated and parts and parts[-1]:
                parts = parts[:-1]
            for raw in parts:
                if raw:
                    add_path(raw, "untracked")
        for raw in dirty_files or []:
            text = str(raw or "")
            if " -> " in text:
                for part in text.split(" -> ", 1):
                    add_path(part, "tracked")
            else:
                add_path(text, "tracked")
        return result

    def _member_diff_text(self, repo_path, base_commit):
        base = self._valid_commit(base_commit)
        if not base:
            return {"text": "", "truncated": False, "error": ""}
        code, output, truncated, error = _git_bounded(
            repo_path, "diff", "--no-ext-diff", "--no-color", base, "--",
            limit=MAX_FOLDER_REPO_DIFF_BYTES, cut_lines=True)
        if code not in (0, 1):
            return {
                "text": "",
                "truncated": False,
                "error": error or "git diff failed",
            }
        text = _clean_diff_text(output, 0)
        text, clipped = _clip_utf8(
            text, MAX_FOLDER_REPO_DIFF_BYTES)
        truncated = bool(truncated or clipped)
        return {
            "text": text,
            "truncated": bool(truncated),
            "error": "",
        }

    def _member_commits(self, repo_path, base_commit):
        base = self._valid_commit(base_commit)
        if not base:
            return []
        result = _git(
            repo_path, "log", "--format=%H%x00%h%x00%s",
            "-n", str(MAX_COMMITS), base + "..HEAD", "--")
        if result.returncode != 0:
            return []
        rows = []
        for line in result.stdout.splitlines():
            cells = line.split("\x00", 2)
            if len(cells) < 3:
                continue
            sha = self._valid_commit(cells[0])
            if not sha:
                continue
            rows.append({
                "sha": sha,
                "shortSha": _clean_text(cells[1], 20),
                "subject": _clean_text(cells[2], 200),
            })
            if len(rows) >= MAX_COMMITS:
                break
        return rows

    def _member_change_stats(self, repo_path, base_commit):
        empty = {
            "files": 0,
            "additions": 0,
            "deletions": 0,
            "binary": 0,
            "items": [],
            "ignoredPaths": 0,
            "truncated": False,
            "diffStat": "",
        }
        base = self._valid_commit(base_commit)
        if not base:
            return empty
        (numstat_code, numstat_output,
         numstat_truncated, _error) = _git_bounded(
            repo_path, "diff", "--no-ext-diff", "--no-color",
            "--numstat", base, "--",
            limit=MAX_NUMSTAT_OUTPUT_BYTES, cut_lines=True)
        if numstat_code != 0:
            return empty
        stats = dict(empty)
        stats["items"] = []
        stats["truncated"] = bool(numstat_truncated)
        for index, line in enumerate(numstat_output.splitlines()):
            if index >= 4000:
                stats["truncated"] = True
                break
            cells = line.split("\t", 2)
            if len(cells) != 3:
                continue
            raw_path = _safe_change_path(cells[2])
            if not raw_path:
                stats["ignoredPaths"] += 1
                continue
            raw_add = cells[0]
            raw_del = cells[1]
            is_binary = raw_add == "-" or raw_del == "-"
            additions = (
                int(raw_add) if raw_add.isdigit() else 0)
            deletions = (
                int(raw_del) if raw_del.isdigit() else 0)
            stats["files"] += 1
            stats["additions"] += additions
            stats["deletions"] += deletions
            if is_binary:
                stats["binary"] += 1
            if len(stats["items"]) < MAX_CHANGE_ITEMS:
                stats["items"].append({
                    "path": raw_path,
                    "additions": additions,
                    "deletions": deletions,
                    "binary": bool(is_binary),
                })
            else:
                stats["truncated"] = True
        stat_code, stat_output, _stat_truncated, _stat_error = _git_bounded(
            repo_path, "diff", "--no-ext-diff", "--no-color",
            "--stat", base, "--",
            limit=MAX_DIFF_STAT + 1024, cut_lines=True)
        if stat_code == 0:
            stats["diffStat"] = _clean_diff_text(
                stat_output.strip(), MAX_DIFF_STAT)
        return stats

    def _remote_branch_status(self, repo_path, remote, branch):
        if not remote:
            return "no_remote", False, ""
        try:
            _validate_remote(remote)
        except MultiRepoError:
            return "unavailable", False, ""
        if not branch:
            return "no_branch", False, ""
        try:
            result = _git(
                repo_path, "ls-remote", "--heads", remote,
                "refs/heads/" + branch)
        except MultiRepoError:
            return "unavailable", False, ""
        if result.returncode != 0:
            return "unavailable", False, ""
        target_ref = "refs/heads/" + branch
        for line in result.stdout.splitlines():
            parts = line.split(None, 1)
            if len(parts) != 2:
                continue
            sha = self._valid_commit(parts[0])
            if sha and parts[1].strip() == target_ref:
                return "present", True, sha.lower()
        return "missing", False, ""

    def _rollup_existing_record(self, records, folder_id, branch,
                                member_name, head_sha):
        if not head_sha:
            return None
        for record in reversed(records or []):
            if record.get("taskFolderId") != folder_id:
                continue
            for result in record.get("results") or []:
                if (result.get("name") == member_name and
                        result.get("kind") == "git" and
                        result.get("head") == head_sha and
                        result.get("branch") == branch and
                        result.get("status") in ("created", "existing") and
                        result.get("prUrl")):
                    return copy.deepcopy(result)
        return None

    def _rollup_member(self, row, inspect_member, member, records):
        kind = member.get("kind") or "dir"
        item = {
            "name": member.get("name") or "",
            "kind": kind,
            "path": str(inspect_member.get("path") or ""),
            "status": inspect_member.get("status") or "missing",
            "exists": bool(inspect_member.get("exists")),
            "branch": inspect_member.get("branch") or "",
            "baseBranch": member.get("baseBranch") or "",
            "baseCommit": member.get("baseCommit") or "",
            "head": inspect_member.get("head") or "",
            "headSha": "",
            "dirty": bool(inspect_member.get("dirty")),
            "dirtyFiles": [],
            "ahead": max(0, int(inspect_member.get("ahead") or 0)),
            "commits": [],
            "commitsTruncated": False,
            "commitCount": max(
                0, int(inspect_member.get("ahead") or 0)),
            "changedFiles": [],
            "changedFilesTruncated": False,
            "remote": member.get("remote") or "",
            "remoteStatus": "no_remote",
            "remoteBranchExists": False,
            "remoteHead": "",
            "remoteMatchesHead": False,
            "changes": {
                "files": 0,
                "additions": 0,
                "deletions": 0,
                "binary": 0,
                "items": [],
                "ignoredPaths": 0,
                "truncated": False,
                "diffStat": "",
            },
            "diffStat": "",
            "prState": "",
            "createable": False,
            "reason": "",
            "prUrl": "",
        }
        for raw_path in inspect_member.get("dirtyFiles") or []:
            safe_path = _safe_change_path(raw_path)
            if safe_path and len(item["dirtyFiles"]) < MAX_DIRTY_FILES:
                item["dirtyFiles"].append(safe_path)

        if kind != "git":
            linked = item["status"] == "linked"
            item["prState"] = "non_git" if linked else "missing"
            item["reason"] = "non_git" if linked else "missing"
            return item

        if item["status"] == "missing" or not item["exists"]:
            item["prState"] = "missing"
            item["reason"] = "missing"
            return item

        repo_path = Path(item["path"])
        item["branch"] = (
            _scan_current_branch(repo_path) or item["branch"] or "")
        head_result = _git(
            repo_path, "rev-parse", "--verify", "HEAD^{commit}")
        if head_result.returncode == 0:
            item["headSha"] = self._valid_commit(head_result.stdout)
        if item["headSha"]:
            item["head"] = item["head"] or item["headSha"][:7]
        item["commits"] = self._member_commits(
            repo_path, item["baseCommit"])
        item["commitCount"] = item["ahead"]
        item["commitsTruncated"] = bool(
            item["ahead"] > len(item["commits"]))
        changed = self._member_changed_files(
            repo_path, item["baseCommit"], inspect_member.get("dirtyFiles"))
        item["changedFiles"] = list(changed.get("paths") or [])
        item["changedFilesTruncated"] = bool(changed.get("truncated"))
        stats = self._member_change_stats(repo_path, item["baseCommit"])
        item["changes"] = stats
        item["diffStat"] = stats.get("diffStat") or ""
        remote_status, remote_exists, remote_head = self._remote_branch_status(
            repo_path, item["remote"], item["branch"])
        item["remoteStatus"] = remote_status
        item["remoteBranchExists"] = bool(remote_exists)
        item["remoteHead"] = remote_head
        item["remoteMatchesHead"] = bool(
            remote_head and item["headSha"] and
            remote_head == item["headSha"].lower())

        existing = self._rollup_existing_record(
            records, row.get("id") or "", item["branch"], item["name"],
            item["headSha"])
        if existing:
            item["prState"] = "existing"
            item["reason"] = "existing_pr"
            item["prUrl"] = existing.get("prUrl") or ""
            item["createable"] = False
            return item

        if item["dirty"]:
            reason = "dirty_worktree"
        elif not item["branch"]:
            reason = "detached_head"
        elif not item["headSha"]:
            reason = "head_unresolved"
        elif item["ahead"] <= 0:
            reason = "no_commits"
        elif item["branch"] == item["baseBranch"]:
            reason = "same_as_base"
        elif not item["remote"]:
            reason = "no_remote"
        elif item["remoteStatus"] == "unavailable":
            reason = "remote_unavailable"
        elif item["remoteStatus"] == "missing":
            reason = "not_pushed"
        elif not item["remoteMatchesHead"]:
            reason = "not_pushed"
        else:
            reason = ""

        item["reason"] = reason
        if not reason:
            item["prState"] = "ready"
            item["createable"] = True
        else:
            item["prState"] = "blocked"
        return item

    @staticmethod
    def _rollup_summary(members):
        return {
            "total": len(members),
            "git": sum(1 for row in members if row.get("kind") == "git"),
            "dir": sum(1 for row in members if row.get("kind") == "dir"),
            "dirty": sum(1 for row in members if row.get("dirty")),
            "missing": sum(
                1 for row in members if row.get("status") == "missing"),
            "createable": sum(1 for row in members if row.get("createable")),
            "existing": sum(
                1 for row in members if row.get("prState") == "existing"),
            "blocked": sum(
                1 for row in members if row.get("prState") == "blocked"),
            "commits": sum(
                max(0, int(row.get("ahead") or 0)) for row in members
                if row.get("kind") == "git"),
            "changedFiles": sum(
                len(row.get("changedFiles") or []) for row in members),
            "files": sum(
                int((row.get("changes") or {}).get("files") or 0)
                for row in members),
            "additions": sum(
                int((row.get("changes") or {}).get("additions") or 0)
                for row in members),
            "deletions": sum(
                int((row.get("changes") or {}).get("deletions") or 0)
                for row in members),
        }

    def _build_rollup(self, folder_id):
        _validate_task_folder_id(folder_id)
        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            snapshot = copy.deepcopy(row)
            records = copy.deepcopy(self.data.get("prRollups") or [])
        inspect, _internal = self._inspect_record(snapshot)
        inspect_by_name = {
            item.get("name"): item for item in inspect.get("members") or []
        }
        members = []
        for member in snapshot.get("members") or []:
            item = inspect_by_name.get(member.get("name")) or {
                "name": member.get("name") or "",
                "kind": member.get("kind") or "dir",
                "path": member.get("path") or "",
                "branch": member.get("branch") or "",
                "exists": False,
                "dirty": False,
                "dirtyFiles": [],
                "status": "missing",
            }
            members.append(
                self._rollup_member(snapshot, item, member, records))
        history = [
            copy.deepcopy(record) for record in records
            if record.get("taskFolderId") == folder_id
        ][-10:]
        rollup = {
            "taskFolderId": folder_id,
            "branch": snapshot.get("branch") or "",
            "path": str(snapshot.get("path") or ""),
            "clean": bool(inspect.get("clean")),
            "summary": self._rollup_summary(members),
            "members": members,
            "lastRollup": copy.deepcopy(history[-1]) if history else None,
            "history": history,
        }
        return snapshot, rollup

    def get_pr_rollup(self, folder_id):
        _folder, rollup = self._build_rollup(folder_id)
        return {"rollup": rollup}

    def _pr_title(self, value, branch):
        raw = ("Agent Office: " + branch) if value is None else value
        if not isinstance(raw, str):
            raise MultiRepoError(
                "PR title must be a string", "bad_title", 400)
        title = raw.strip()
        if (not title or len(title) > MAX_PR_TITLE_LENGTH or
                "\x00" in title or
                re.search(r"[\x00-\x1f\x7f]", title)):
            raise MultiRepoError(
                "PR title must be 1..%d single-line characters" %
                MAX_PR_TITLE_LENGTH, "bad_title", 400)
        return title

    def _pr_body(self, value, branch, folder_id):
        raw = value
        if raw is None:
            raw = (
                "Created from Agent Office multi-repo PR rollup.\n\n"
                "Task Folder: `%s`\nBranch: `%s`" % (folder_id, branch))
        if not isinstance(raw, str):
            raise MultiRepoError(
                "PR body must be a string", "bad_body", 400)
        body = raw.strip()
        if (not body or len(body) > MAX_PR_BODY_LENGTH or
                "\x00" in body or
                re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", body)):
            raise MultiRepoError(
                "PR body must be 1..%d safe characters" %
                MAX_PR_BODY_LENGTH, "bad_body", 400)
        return body

    def _resolve_gh_path(self):
        requested = str(os.environ.get("AO_GH_BIN") or "").strip()
        found = shutil.which(requested) if requested else shutil.which("gh")
        return found or ""

    def _find_existing_pr(self, gh_path, repo_path, branch):
        command = [
            gh_path, "pr", "list", "--head", branch, "--state", "all",
            "--json", "url,state,headRefName,baseRefName,number",
            "--limit", "10",
        ]
        ok, stdout, code, error = _run_gh_command(
            command, repo_path, timeout=GH_TIMEOUT)
        if not ok:
            return None, code, error
        try:
            rows = json.loads(stdout.strip() or "[]")
        except ValueError:
            return (
                None, "gh_invalid_json",
                "gh_invalid_json: GitHub CLI returned invalid JSON")
        if not isinstance(rows, list):
            return (
                None, "gh_invalid_json",
                "gh_invalid_json: GitHub CLI response was not an array")
        for row in rows:
            if not isinstance(row, dict):
                continue
            head_name = str(row.get("headRefName") or "").strip()
            if head_name and head_name != branch:
                continue
            try:
                url = _validate_pr_url(row.get("url"))
            except MultiRepoError:
                continue
            state = _clean_text(row.get("state"), 40).upper()
            if state not in ("OPEN", "CLOSED", "MERGED"):
                state = "UNKNOWN"
            return {
                "prUrl": url,
                "prState": state,
                "reason": "existing_pr",
            }, "", ""
        return None, "", ""

    def _create_pr(self, gh_path, repo_path, branch, base_branch,
                   title, body_text, draft):
        command = [
            gh_path, "pr", "create",
            "--title", title,
            "--body", body_text,
            "--head", branch,
        ]
        if base_branch and base_branch != "HEAD":
            _validate_branch(base_branch)
            command.extend(["--base", base_branch])
        if draft:
            command.append("--draft")
        ok, stdout, code, error = _run_gh_command(
            command, repo_path, timeout=GH_TIMEOUT)
        if not ok:
            return None, code, error
        url = _extract_safe_pr_url(stdout)
        if not url:
            return (
                None, "unsafe_pr_url",
                "gh pr create did not return a safe https pull request URL")
        return {
            "prUrl": url,
            "prState": "OPEN",
            "reason": "created",
        }, "", ""

    def _rollup_result_entry(self, member, status, reason="", pr_url="",
                             pr_state="", error=""):
        entry = {
            "name": member.get("name") or "",
            "kind": member.get("kind") or "",
            "status": status,
            "branch": member.get("branch") or "",
            "head": member.get("headSha") or "",
            "shortHead": member.get("head") or "",
            "reason": _clean_text(reason, 80),
            "prState": _clean_text(pr_state, 40).upper(),
            "error": _clean_text(error, ERROR_TEXT_LIMIT),
        }
        if pr_url:
            entry["prUrl"] = _validate_pr_url(pr_url)
        return entry

    @staticmethod
    def _apply_rollup_results(rollup, results):
        by_name = {row.get("name"): row for row in results}
        for member in rollup.get("members") or []:
            result = by_name.get(member.get("name"))
            if not result:
                continue
            member["reason"] = result.get("reason") or member.get("reason") or ""
            if result.get("status") in ("created", "existing"):
                member["prState"] = "existing"
                member["createable"] = False
                if result.get("prUrl"):
                    member["prUrl"] = result["prUrl"]
            elif result.get("status") == "failed":
                # 保留原可创建性与刷新入口，允许处理失败原因后重试。
                member["reason"] = result.get("reason") or member.get("reason") or ""
            elif result.get("status") == "skipped":
                member["createable"] = False
        rollup["summary"] = MultiRepoStore._rollup_summary(
            rollup.get("members") or [])
        return rollup

    def create_pr_rollup(self, folder_id, body):
        _validate_task_folder_id(folder_id)
        with self._rollup_lock(folder_id):
            return self._create_pr_rollup_serialized(folder_id, body)

    def _create_pr_rollup_serialized(self, folder_id, body):
        _validate_task_folder_id(folder_id)
        body = _require_object(body)
        if body.get("confirm") is not True:
            raise MultiRepoError(
                "explicit confirmation is required",
                "confirmation_required", 409)
        draft = body.get("draft", False)
        if not isinstance(draft, bool):
            raise MultiRepoError(
                "draft must be a boolean", "bad_draft", 400)
        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            if row.get("status") == "released":
                raise MultiRepoError(
                    "Task Folder has been released",
                    "task_folder_released", 409)
        title = self._pr_title(body.get("title"), row.get("branch") or "")
        body_text = self._pr_body(
            body.get("body"), row.get("branch") or "", folder_id)

        _snapshot, rollup = self._build_rollup(folder_id)
        member_by_name = {
            member.get("name"): member for member in rollup["members"]
        }
        with self.lock:
            current = self._find_task_folder_locked(folder_id)
            if not current or current.get("status") != "active":
                raise MultiRepoError(
                    "Task Folder has been released",
                    "task_folder_released", 409)
            rollup_records = copy.deepcopy(
                self.data.get("prRollups") or [])
        gh_path = self._resolve_gh_path()
        results = []
        for member_row in row.get("members") or []:
            name = member_row.get("name") or ""
            member = member_by_name.get(name) or {}
            kind = member_row.get("kind") or "dir"
            if kind != "git":
                results.append(self._rollup_result_entry(
                    member, "skipped", "non_git"))
                continue
            if member.get("status") == "missing":
                results.append(self._rollup_result_entry(
                    member, "skipped", "missing"))
                continue
            branch = member.get("branch") or ""
            head_sha = member.get("headSha") or ""
            existing_replay = self._rollup_existing_record(
                rollup_records,
                folder_id, branch, name, head_sha)
            if existing_replay:
                results.append(self._rollup_result_entry(
                    member, "existing", "idempotent_replay",
                    existing_replay.get("prUrl") or "",
                    existing_replay.get("prState") or "UNKNOWN"))
                continue
            if member.get("dirty"):
                results.append(self._rollup_result_entry(
                    member, "skipped", "dirty_worktree"))
                continue
            if not branch:
                results.append(self._rollup_result_entry(
                    member, "skipped", "detached_head"))
                continue
            if not head_sha:
                results.append(self._rollup_result_entry(
                    member, "skipped", "head_unresolved"))
                continue
            if int(member.get("ahead") or 0) <= 0:
                results.append(self._rollup_result_entry(
                    member, "skipped", "no_commits"))
                continue
            if branch == (member.get("baseBranch") or ""):
                results.append(self._rollup_result_entry(
                    member, "skipped", "same_as_base"))
                continue
            if not member.get("remote"):
                results.append(self._rollup_result_entry(
                    member, "skipped", "no_remote"))
                continue
            if member.get("remoteStatus") == "unavailable":
                results.append(self._rollup_result_entry(
                    member, "failed", "remote_unavailable",
                    error="remote branch state could not be checked"))
                continue
            if member.get("remoteStatus") == "missing":
                results.append(self._rollup_result_entry(
                    member, "skipped", "not_pushed"))
                continue
            if not gh_path:
                results.append(self._rollup_result_entry(
                    member, "failed", "gh_missing",
                    error="GitHub CLI (gh) is not installed"))
                continue

            repo_path = Path(member.get("path") or "")
            try:
                existing_pr, code, error = self._find_existing_pr(
                    gh_path, repo_path, branch)
            except MultiRepoError as exc:
                existing_pr, code, error = None, exc.code, str(exc)
            if code:
                results.append(self._rollup_result_entry(
                    member, "failed", code, error=error))
                continue
            if existing_pr:
                results.append(self._rollup_result_entry(
                    member, "existing", existing_pr.get("reason") or "existing_pr",
                    existing_pr["prUrl"], existing_pr.get("prState") or "UNKNOWN"))
                continue
            if not member.get("remoteMatchesHead"):
                results.append(self._rollup_result_entry(
                    member, "skipped", "not_pushed"))
                continue

            try:
                created, code, error = self._create_pr(
                    gh_path, repo_path, branch,
                    member.get("baseBranch") or "",
                    title, body_text, draft)
            except MultiRepoError as exc:
                created, code, error = None, exc.code, str(exc)
            if code:
                results.append(self._rollup_result_entry(
                    member, "failed", code, error=error))
            else:
                results.append(self._rollup_result_entry(
                    member, "created", created.get("reason") or "created",
                    created["prUrl"], created.get("prState") or "OPEN"))

        self._apply_rollup_results(rollup, results)
        now = _now()
        record = {
            "id": "prr-" + uuid.uuid4().hex,
            "taskFolderId": folder_id,
            "branch": row.get("branch") or "",
            "createdAt": now,
            "completedAt": now,
            "results": results,
        }
        with self.lock:
            self.data.setdefault("prRollups", []).append(record)
            if len(self.data["prRollups"]) > PR_ROLLUP_HISTORY_LIMIT:
                self.data["prRollups"] = self.data["prRollups"][
                    -PR_ROLLUP_HISTORY_LIMIT:]
            try:
                self._save()
            except Exception as exc:
                try:
                    self.data["prRollups"].remove(record)
                except ValueError:
                    pass
                raise MultiRepoError(
                    "could not save PR rollup record: " +
                    redact_text(str(exc)),
                    "state_write_failed", 500,
                    payload={"rollup": rollup, "results": results})
        rollup["lastRollup"] = copy.deepcopy(record)
        history = [
            copy.deepcopy(item)
            for item in self.data.get("prRollups") or []
            if item.get("taskFolderId") == folder_id
        ][-10:]
        rollup["history"] = history
        failed = [
            row.get("name") for row in results
            if row.get("status") == "failed"
        ]
        if failed:
            raise MultiRepoError(
                "one or more repositories could not create pull requests",
                "pr_rollup_failed", 409,
                details={"members": failed},
                payload={
                    "rollup": rollup,
                    "record": record,
                    "results": results,
                })
        return {
            "rollup": rollup,
            "record": record,
            "results": results,
        }

    # -------------------------------------------------------------- Commit

    def _commit_message(self, value, branch):
        if value is None:
            message = "Multi-repo task: " + branch
        else:
            if not isinstance(value, str):
                raise MultiRepoError(
                    "message must be a string", "bad_message", 400)
            message = value.strip()
        if (not message or len(message) > MAX_COMMIT_MESSAGE_LENGTH or
                "\x00" in message):
            raise MultiRepoError(
                "message must be 1..%d characters" %
                MAX_COMMIT_MESSAGE_LENGTH,
                "bad_message", 400)
        return message

    def commit_task_folder(self, folder_id, body):
        _validate_task_folder_id(folder_id)
        body = _require_object(body)
        if body.get("confirm") is not True:
            raise MultiRepoError(
                "explicit confirmation is required",
                "confirmation_required", 409)
        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            if row.get("status") == "released":
                raise MultiRepoError(
                    "Task Folder has been released",
                    "task_folder_released", 409)
            message = self._commit_message(body.get("message"), row["branch"])
            inspect, internal = self._inspect_record(row)
            inspect_by_name = {
                item["name"]: item for item in inspect["members"]
            }

            dirty_members = []
            preflight_errors = []
            for member in row["members"]:
                if member["kind"] != "git":
                    continue
                item = inspect_by_name.get(member["name"]) or {}
                if item.get("status") == "missing" or not item.get("dirty"):
                    continue
                dirty_members.append(member)
                meta = internal.get(member["name"]) or {}
                for variable in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
                    try:
                        result = _git(
                            member["path"], "var", variable,
                            timeout=GIT_TIMEOUT)
                    except MultiRepoError as exc:
                        preflight_errors.append({
                            "name": member["name"],
                            "variable": variable,
                            "error": str(exc),
                        })
                        break
                    if result.returncode != 0 or not result.stdout.strip():
                        preflight_errors.append({
                            "name": member["name"],
                            "variable": variable,
                            "error": _safe_git_error(result),
                        })
                        break
            if preflight_errors:
                names = []
                for item in preflight_errors:
                    if item["name"] not in names:
                        names.append(item["name"])
                raise MultiRepoError(
                    "Git author/committer identity is not configured",
                    "git_identity_missing", 409,
                    details={
                        "members": names,
                        "errors": preflight_errors,
                    })

            results = []
            failed = []
            committed_any = False
            dirty_names = {m["name"] for m in dirty_members}
            for member in row["members"]:
                name = member["name"]
                kind = member["kind"]
                if kind != "git":
                    results.append({
                        "name": name,
                        "kind": kind,
                        "committed": False,
                        "skipped": "non_git",
                    })
                    continue
                item = inspect_by_name.get(name) or {}
                if item.get("status") == "missing":
                    results.append({
                        "name": name,
                        "kind": kind,
                        "committed": False,
                        "skipped": "missing",
                    })
                    continue
                if name not in dirty_names:
                    results.append({
                        "name": name,
                        "kind": kind,
                        "committed": False,
                        "skipped": "clean",
                    })
                    continue

                error = ""
                try:
                    added = _git(
                        member["path"], "add", "-A", timeout=GIT_TIMEOUT)
                except MultiRepoError as exc:
                    added = None
                    error = str(exc)
                if not error and added.returncode != 0:
                    error = "git add failed: " + _safe_git_error(added)
                if not error:
                    try:
                        committed = _git(
                            member["path"], "commit", "-m", message,
                            timeout=GIT_TIMEOUT)
                    except MultiRepoError as exc:
                        committed = None
                        error = str(exc)
                    if not error and committed.returncode != 0:
                        error = "git commit failed: " + _safe_git_error(
                            committed)
                sha = ""
                if not error:
                    head = _git(member["path"], "rev-parse", "HEAD")
                    sha = head.stdout.strip() if head.returncode == 0 else ""
                    before = (internal.get(name) or {}).get("headFull") or ""
                    if not sha or (before and sha == before):
                        error = "commit did not create a new commit"
                        sha = ""
                if error:
                    error = redact_text(error, ERROR_TEXT_LIMIT)
                    failed.append(name)
                    results.append({
                        "name": name,
                        "kind": kind,
                        "committed": False,
                        "error": error,
                    })
                else:
                    committed_any = True
                    results.append({
                        "name": name,
                        "kind": kind,
                        "committed": True,
                        "sha": sha,
                    })

            after_inspect, _after_internal = self._inspect_record(row)
            if failed:
                raise MultiRepoError(
                    "one or more repositories could not be committed",
                    "commit_failed", 409,
                    details={"members": failed},
                    payload={
                        "taskFolder": self._public_task_folder(row),
                        "results": results,
                        "inspect": after_inspect,
                    })
            if committed_any:
                old_updated = row.get("updatedAt")
                old_commit_at = row.get("lastCommitAt")
                old_commit_message = row.get("lastCommitMessage")
                now = _now()
                row["lastCommitAt"] = now
                row["lastCommitMessage"] = message
                row["updatedAt"] = now
                try:
                    self._save()
                except Exception as exc:
                    row["updatedAt"] = old_updated
                    if old_commit_at is None:
                        row.pop("lastCommitAt", None)
                    else:
                        row["lastCommitAt"] = old_commit_at
                    if old_commit_message is None:
                        row.pop("lastCommitMessage", None)
                    else:
                        row["lastCommitMessage"] = old_commit_message
                    raise MultiRepoError(
                        "could not save commit metadata: " +
                        redact_text(str(exc)),
                        "state_write_failed", 500,
                        payload={
                            "taskFolder": self._public_task_folder(row),
                            "results": results,
                            "inspect": after_inspect,
                        })
            return {
                "taskFolder": self._public_task_folder(row),
                "results": results,
                "inspect": after_inspect,
            }

    # ------------------------------------------------------------- Release

    def _root_residual(self, root):
        if not os.path.lexists(root):
            return False
        if os.path.islink(root) or not root.is_dir():
            return True
        try:
            return next(root.iterdir(), None) is not None
        except OSError:
            return True

    def _release_failure(self, row, message, code, member="", error="",
                         removed=None, remaining=None):
        payload = {
            "taskFolder": self._public_task_folder(row),
            "released": False,
        }
        if removed is not None:
            payload["removed"] = list(removed)
        if remaining is not None:
            payload["remaining"] = list(remaining)
        details = {}
        if member:
            details["member"] = member
        if error:
            details["error"] = redact_text(error, ERROR_TEXT_LIMIT)
        if removed is not None:
            details["removed"] = list(removed)
        if remaining is not None:
            details["remaining"] = list(remaining)
        return MultiRepoError(
            message, code, 502, details=details, payload=payload)

    def release_task_folder(self, folder_id, body):
        _validate_task_folder_id(folder_id)
        body = _require_object(body)
        if body.get("confirm") is not True:
            raise MultiRepoError(
                "explicit confirmation is required",
                "confirmation_required", 409)
        force = body.get("force", False)
        if not isinstance(force, bool):
            raise MultiRepoError(
                "force must be a boolean", "bad_force", 400)

        with self.lock:
            row = self._find_task_folder_locked(folder_id)
            if not row:
                raise MultiRepoError(
                    "Task Folder not found", "not_found", 404)
            root = self._verified_task_root(row)
            if row.get("status") == "released":
                return {
                    "taskFolder": self._public_task_folder(row),
                    "released": True,
                    "residual": self._root_residual(root),
                }

            inspect, internal = self._inspect_record(row)
            inspect_by_name = {
                item["name"]: item for item in inspect["members"]
            }
            dirty = []
            for member in row["members"]:
                if member["kind"] != "git":
                    continue
                item = inspect_by_name.get(member["name"]) or {}
                if item.get("status") != "missing" and item.get("dirty"):
                    dirty.append(member["name"])
            if dirty:
                raise MultiRepoError(
                    "worktree has uncommitted changes",
                    "worktree_dirty", 409,
                    details={"members": dirty})

            unmerged = []
            for member in row["members"]:
                if member["kind"] != "git":
                    continue
                item = inspect_by_name.get(member["name"]) or {}
                meta = internal.get(member["name"]) or {}
                if item.get("status") == "missing":
                    continue
                if meta.get("gitError"):
                    raise self._release_failure(
                        row,
                        "could not inspect worktree before release",
                        "release_failed",
                        member=member["name"],
                        error=meta["gitError"],
                        removed=[],
                        remaining=[
                            m["name"] for m in row["members"]
                        ])
                if int(item.get("ahead") or 0) > 0:
                    unmerged.append(member["name"])
            if unmerged and not force:
                raise MultiRepoError(
                    "worktree contains unmerged commits",
                    "unmerged_commits", 409,
                    details={"members": unmerged})

            removed = []
            remaining = [m["name"] for m in row["members"]]
            for member in row["members"]:
                if member["kind"] != "git":
                    continue
                name = member["name"]
                target = Path(member["path"])
                item = inspect_by_name.get(name) or {}
                if item.get("status") == "missing":
                    removed.append(name)
                    if name in remaining:
                        remaining.remove(name)
                    continue
                try:
                    result = _git(
                        target, "worktree", "remove", str(target),
                        timeout=WORKTREE_TIMEOUT)
                except MultiRepoError as exc:
                    raise self._release_failure(
                        row,
                        "could not remove worktree for %s" % name,
                        "release_failed",
                        member=name,
                        error=str(exc),
                        removed=removed,
                        remaining=remaining)
                if result.returncode != 0:
                    raise self._release_failure(
                        row,
                        "could not remove worktree for %s" % name,
                        "release_failed",
                        member=name,
                        error=_safe_git_error(result),
                        removed=removed,
                        remaining=remaining)
                if os.path.lexists(target):
                    raise self._release_failure(
                        row,
                        "worktree path still exists after removal: " + name,
                        "release_failed",
                        member=name,
                        error="path retained after git worktree remove",
                        removed=removed,
                        remaining=remaining)
                removed.append(name)
                if name in remaining:
                    remaining.remove(name)

            for member in row["members"]:
                if member["kind"] != "dir":
                    continue
                name = member["name"]
                target = Path(member["path"])
                if not os.path.lexists(target):
                    removed.append(name)
                    if name in remaining:
                        remaining.remove(name)
                    continue
                if not os.path.islink(target):
                    # 用户把链接替换成了真实文件/目录时绝不删除，留作 residual。
                    if name in remaining:
                        remaining.remove(name)
                    continue
                try:
                    os.unlink(target)
                except OSError as exc:
                    raise self._release_failure(
                        row,
                        "could not unlink linked member: " + name,
                        "release_failed",
                        member=name,
                        error=str(exc),
                        removed=removed,
                        remaining=remaining)
                removed.append(name)
                if name in remaining:
                    remaining.remove(name)

            residual = self._root_residual(root)
            old_updated = row.get("updatedAt")
            old_status = row.get("status")
            old_released_at = row.get("releasedAt")
            now = _now()
            row["status"] = "released"
            row["releasedAt"] = now
            row["updatedAt"] = now
            try:
                self._save()
            except Exception as exc:
                row["status"] = old_status
                row["releasedAt"] = old_released_at
                row["updatedAt"] = old_updated
                raise MultiRepoError(
                    "could not save Task Folder release: " +
                    redact_text(str(exc)),
                    "state_write_failed", 500,
                    details={
                        "removed": removed,
                        "remaining": remaining,
                    },
                    payload={
                        "taskFolder": self._public_task_folder(row),
                        "released": False,
                        "residual": residual,
                        "removed": removed,
                        "remaining": remaining,
                    })
            return {
                "taskFolder": self._public_task_folder(row),
                "released": True,
                "residual": residual,
            }

    # --------------------------------------------------------------- 路由

    def dispatch_get(self, path):
        parts = [part for part in path.split("/") if part]
        if parts == ["multi-repo", "projects"]:
            return 200, self.list_projects()
        if (len(parts) == 3 and parts[0] == "multi-repo" and
                parts[1] == "projects"):
            return 200, self.get_project(parts[2])
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "projects" and parts[3] == "task-folders"):
            return 200, self.list_task_folders(parts[2])
        if (len(parts) == 3 and parts[0] == "multi-repo" and
                parts[1] == "task-folders"):
            return 200, self.get_task_folder(parts[2])
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "task-folders" and
                parts[3] == "pr-rollup"):
            return 200, self.get_pr_rollup(parts[2])
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "task-folders" and parts[3] == "diff"):
            return 200, self.get_task_folder_diff(parts[2])
        return 404, {"error": "not found", "code": "not_found"}

    def dispatch_post(self, path, body):
        body = _require_object(body)
        parts = [part for part in path.split("/") if part]
        if parts == ["multi-repo", "scan"]:
            return 200, self.scan(body)
        if parts == ["multi-repo", "projects"]:
            return 201, self.create_project(body)
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "projects" and parts[3] == "task-folders"):
            return 201, self.create_task_folder(parts[2], body)
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "task-folders" and parts[3] == "commit"):
            return 200, self.commit_task_folder(parts[2], body)
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "task-folders" and parts[3] == "release"):
            return 200, self.release_task_folder(parts[2], body)
        if (len(parts) == 4 and parts[0] == "multi-repo" and
                parts[1] == "task-folders" and
                parts[3] == "pr-rollup"):
            return 200, self.create_pr_rollup(parts[2], body)
        return 404, {"error": "not found", "code": "not_found"}

    def dispatch_delete(self, path):
        parts = [part for part in path.split("/") if part]
        if (len(parts) == 3 and parts[0] == "multi-repo" and
                parts[1] == "projects"):
            return 200, self.delete_project(parts[2])
        return 404, {"error": "not found", "code": "not_found"}
