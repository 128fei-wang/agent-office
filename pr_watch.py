#!/usr/bin/env python3
"""PR 看护：轮询 GitHub PR 状态并向协调者投递去重后的修复提醒。

本模块只使用 Python 3.9 标准库。它不保存评论正文、检查日志或 gh 原始输出，
也不执行 push/merge；所有提醒均通过 orchestration 的持久队列发送。
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit


STATE_VERSION = 1
STATE_FILENAME = "pr-watches.json"
HISTORY_LIMIT = 20
ERROR_TEXT_LIMIT = 300
MAX_PR_URL_LENGTH = 500
MAX_BRANCH_LENGTH = 200
MAX_CHECK_NAME_LENGTH = 120
MAX_FAILING_CHECKS = 40
MAX_GH_STDOUT_BYTES = 2 * 1024 * 1024
MAX_GH_STDERR_BYTES = 16 * 1024
GH_TIMEOUT_SECONDS = 30
DEFAULT_POLL_INTERVAL = 120.0
MIN_POLL_INTERVAL = 1.0
MAX_POLL_INTERVAL = 3600.0
AUTOPOLL_DISABLED_VALUES = {"0", "false", "off"}

WATCH_ID_RE = re.compile(r"^pw-[0-9a-f]{6,64}$")
RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$")
PR_URL_PATH_RE = re.compile(
    r"^/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/([1-9][0-9]{0,11})$")
PR_URL_HOST_RE = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]+")
HTML_TAG_RE = re.compile(r"<[^>]*>")
WHITESPACE_RE = re.compile(r"\s+")

_URL_CREDENTIAL_RE = re.compile(r"(https?://)([^/\s:@]+):([^/\s@]+)@")
_BEARER_RE = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+")
_TOKEN_PREFIX_RE = re.compile(
    r"(?i)(?:ghp|gho|ghu|ghs|github_pat|xox[baprs]|sk|pk|rk)"
    r"[-_][A-Za-z0-9_-]{6,}")
_KEY_VALUE_RE = re.compile(
    r"(?i)((?:token|secret|password|passwd|api[_-]?key|access[_-]?token|"
    r"auth[_-]?token|authorization)\s*[:=]\s*)[^\s,;]+")

FAIL_CHECK_VALUES = {
    "FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED",
    "STARTUP_FAILURE", "PAGE_ERROR", "CANCELLED",
}
PENDING_CHECK_VALUES = {
    "IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED", "EXPECTED",
}
SKIPPED_CHECK_VALUES = {"SKIPPED", "NEUTRAL"}
PASS_CHECK_VALUES = {"SUCCESS"}
CHECK_STATUS_VALUES = {
    "COMPLETED", "IN_PROGRESS", "QUEUED", "PENDING", "WAITING",
    "REQUESTED", "EXPECTED", "SUCCESS", "FAILURE", "ERROR",
}
CHECK_CONCLUSION_VALUES = (
    FAIL_CHECK_VALUES | PENDING_CHECK_VALUES | SKIPPED_CHECK_VALUES |
    PASS_CHECK_VALUES | {"STALE", "UNKNOWN"}
)
PR_STATE_VALUES = {"OPEN", "CLOSED", "MERGED", "UNKNOWN"}
MERGEABLE_VALUES = {"MERGEABLE", "CONFLICTING", "UNKNOWN"}
MERGE_STATE_VALUES = {
    "BEHIND", "BLOCKED", "CLEAN", "CONFLICTING", "DIRTY", "DRAFT",
    "HAS_HOOKS", "UNKNOWN", "UNSTABLE", "UNKNOWN",
}
REVIEW_DECISION_VALUES = {
    "", "APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED",
    "REVIEW_REQUIRED", "UNKNOWN",
}


class PrWatchError(RuntimeError):
    """面向 API 的扁平错误，保留稳定 code 与 HTTP 状态码。"""

    def __init__(self, message, code="bad_request", status=400):
        self.code = str(code or "bad_request")
        self.status = int(status or 400)
        super().__init__(redact_text(message, ERROR_TEXT_LIMIT))


def utc_now():
    return datetime.datetime.now(
        datetime.timezone.utc).replace(microsecond=0).isoformat().replace(
            "+00:00", "Z")


def _replacement(match):
    text = match.group(0)
    if match.re is _URL_CREDENTIAL_RE:
        return match.group(1) + "[redacted]@"
    if match.re is _BEARER_RE:
        return match.group(1) + "[redacted]"
    if "=" in text:
        return text.split("=", 1)[0] + "=[redacted]"
    if ":" in text:
        return text.split(":", 1)[0] + ": [redacted]"
    return "[redacted]"


def redact_text(value, limit=ERROR_TEXT_LIMIT, extra_secrets=None):
    """移除常见凭据形态、已知密钥值并截断，绝不用于保存原始输出。"""
    text = str(value or "").replace("\x00", "")
    secrets_list = sorted(
        {str(item) for item in (extra_secrets or []) if item and len(str(item)) >= 6},
        key=len,
        reverse=True,
    )
    for secret in secrets_list:
        text = text.replace(secret, "[redacted]")
    text = _URL_CREDENTIAL_RE.sub(_replacement, text)
    text = _BEARER_RE.sub(_replacement, text)
    text = _TOKEN_PREFIX_RE.sub("[redacted]", text)
    text = _KEY_VALUE_RE.sub(_replacement, text)
    text = CONTROL_RE.sub(" ", text)
    text = WHITESPACE_RE.sub(" ", text).strip()
    if limit and len(text) > limit:
        text = text[:limit].rstrip()
    return text


def _clean_branch(value):
    text = redact_text(value, MAX_BRANCH_LENGTH)
    return text


def _sanitize_check_name(value):
    text = str(value or "")
    text = HTML_TAG_RE.sub("", text)
    text = CONTROL_RE.sub(" ", text)
    text = WHITESPACE_RE.sub(" ", text).strip()
    if not text:
        text = "check"
    text = redact_text(text, MAX_CHECK_NAME_LENGTH)
    return text or "check"


def _enum_text(value, allowed, default=""):
    text = str(value or "").strip().upper()
    return text if text in allowed else default


def _validate_run_id(value, field="runId"):
    if not isinstance(value, str) or not RUN_ID_RE.fullmatch(value):
        raise PrWatchError(field + " is required and must be a safe identifier",
                           "bad_" + ("run_id" if field == "runId" else "code_run_id"),
                           400)
    return value


def validate_pr_url(value):
    """校验并返回安全的 https PR URL；拒绝查询串、片段和凭据。"""
    if not isinstance(value, str):
        raise PrWatchError("prUrl must be an https pull request URL",
                           "bad_pr_url", 400)
    if not value or len(value) > MAX_PR_URL_LENGTH:
        raise PrWatchError("prUrl is empty or too long", "bad_pr_url", 400)
    if value != value.strip() or CONTROL_RE.search(value) or WHITESPACE_RE.search(value):
        raise PrWatchError("prUrl contains whitespace or control characters",
                           "bad_pr_url", 400)
    if "\\" in value or "?" in value or "#" in value:
        raise PrWatchError("prUrl must not contain a query, fragment, or backslash",
                           "bad_pr_url", 400)
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise PrWatchError("prUrl is malformed", "bad_pr_url", 400)
    if parsed.scheme != "https":
        raise PrWatchError("prUrl must use https", "bad_pr_url", 400)
    if not parsed.netloc or not parsed.hostname:
        raise PrWatchError("prUrl hostname is required", "bad_pr_url", 400)
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise PrWatchError("prUrl must not include credentials", "bad_pr_url", 400)
    if parsed.query or parsed.fragment:
        raise PrWatchError("prUrl must not include query or fragment",
                           "bad_pr_url", 400)
    if not PR_URL_HOST_RE.fullmatch(parsed.netloc):
        raise PrWatchError("prUrl hostname is invalid", "bad_pr_url", 400)
    if port is not None and not (1 <= port <= 65535):
        raise PrWatchError("prUrl port is invalid", "bad_pr_url", 400)
    match = PR_URL_PATH_RE.fullmatch(parsed.path)
    if not match:
        raise PrWatchError("prUrl must point to /<owner>/<repo>/pull/<number>",
                           "bad_pr_url", 400)
    owner, repo, number = match.groups()
    if owner in (".", "..") or repo in (".", ".."):
        raise PrWatchError("prUrl repository path is invalid", "bad_pr_url", 400)
    return value


def _empty_checks():
    return {
        "total": 0,
        "passing": 0,
        "failing": 0,
        "pending": 0,
        "skipped": 0,
    }


def _empty_status():
    return {
        "state": "",
        "mergeable": "",
        "mergeStateStatus": "",
        "reviewDecision": "",
        "checks": _empty_checks(),
        "failingChecks": [],
        "commentsCount": 0,
        "reviewsCount": 0,
    }


def _empty_action_info():
    return {
        "triggered": False,
        "reason": "",
        "messageId": "",
        "fingerprint": "",
    }


def _new_watch(watch_id, run_id, code_run_id, pr_url, branch, now):
    return {
        "id": watch_id,
        "runId": run_id,
        "codeRunId": code_run_id,
        "prUrl": pr_url,
        "branch": branch,
        "enabled": True,
        "createdAt": now,
        "updatedAt": now,
        "lastPollAt": "",
        "polls": 0,
        "commentsSeen": -1,
        "lastStatus": _empty_status(),
        "lastFingerprint": "",
        "lastActionFingerprint": "",
        "lastActionAt": "",
        "lastActionInfo": _empty_action_info(),
        "lastError": "",
        "lastErrorCode": "",
        "history": [],
    }


def _canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _fingerprint(value):
    return hashlib.sha256(_canonical_json(value).encode("utf-8")).hexdigest()[:16]


def _normalize_bool(value, default=False):
    return value if isinstance(value, bool) else bool(default)


def _normalize_nonnegative_int(value, default=0):
    if isinstance(value, bool):
        return default
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return default


def _normalize_int(value, default=-1):
    if isinstance(value, bool):
        return default
    try:
        return max(-1, int(value))
    except (TypeError, ValueError):
        return default


def _normalize_status(raw):
    out = _empty_status()
    if not isinstance(raw, dict):
        return out
    out["state"] = _enum_text(raw.get("state"), PR_STATE_VALUES, "")
    out["mergeable"] = _enum_text(raw.get("mergeable"), MERGEABLE_VALUES, "")
    out["mergeStateStatus"] = _enum_text(
        raw.get("mergeStateStatus"), MERGE_STATE_VALUES, "")
    out["reviewDecision"] = _enum_text(
        raw.get("reviewDecision"), REVIEW_DECISION_VALUES, "")
    checks = raw.get("checks")
    if isinstance(checks, dict):
        for key in ("total", "passing", "failing", "pending", "skipped"):
            out["checks"][key] = _normalize_nonnegative_int(checks.get(key))
    failing = raw.get("failingChecks")
    if isinstance(failing, list):
        for row in failing[:MAX_FAILING_CHECKS]:
            if not isinstance(row, dict):
                continue
            out["failingChecks"].append({
                "name": _sanitize_check_name(row.get("name")),
                "status": _enum_text(
                    row.get("status"), CHECK_STATUS_VALUES, ""),
                "conclusion": _enum_text(
                    row.get("conclusion"), CHECK_CONCLUSION_VALUES, ""),
            })
    out["commentsCount"] = _normalize_nonnegative_int(raw.get("commentsCount"))
    out["reviewsCount"] = _normalize_nonnegative_int(raw.get("reviewsCount"))
    return out


def _normalize_action_info(raw):
    out = _empty_action_info()
    if not isinstance(raw, dict):
        return out
    out["triggered"] = _normalize_bool(raw.get("triggered"))
    out["reason"] = redact_text(raw.get("reason"), 80)
    out["messageId"] = redact_text(raw.get("messageId"), 120)
    out["fingerprint"] = redact_text(raw.get("fingerprint"), 64)
    return out


def _normalize_history(raw):
    rows = []
    if not isinstance(raw, list):
        return rows
    for item in raw[-HISTORY_LIMIT:]:
        if not isinstance(item, dict):
            continue
        row = {
            "at": redact_text(item.get("at"), 80),
            "ok": _normalize_bool(item.get("ok")),
            "actionTriggered": _normalize_bool(
                item.get("actionTriggered")),
        }
        status_text = redact_text(item.get("status"), 300)
        if status_text:
            row["status"] = status_text
        error_text = redact_text(item.get("error"), ERROR_TEXT_LIMIT)
        if error_text:
            row["error"] = error_text
        rows.append(row)
    return rows[-HISTORY_LIMIT:]


def _normalize_watch(raw):
    if not isinstance(raw, dict):
        return None
    watch_id = str(raw.get("id") or "")
    run_id = str(raw.get("runId") or "")
    if not WATCH_ID_RE.fullmatch(watch_id) or not RUN_ID_RE.fullmatch(run_id):
        return None
    try:
        pr_url = validate_pr_url(raw.get("prUrl"))
    except PrWatchError:
        return None
    code_run_id = str(raw.get("codeRunId") or "")
    if code_run_id and not RUN_ID_RE.fullmatch(code_run_id):
        code_run_id = ""
    return {
        "id": watch_id,
        "runId": run_id,
        "codeRunId": code_run_id,
        "prUrl": pr_url,
        "branch": _clean_branch(raw.get("branch")),
        "enabled": _normalize_bool(raw.get("enabled"), True),
        "createdAt": redact_text(raw.get("createdAt"), 80),
        "updatedAt": redact_text(raw.get("updatedAt"), 80),
        "lastPollAt": redact_text(raw.get("lastPollAt"), 80),
        "polls": _normalize_nonnegative_int(raw.get("polls")),
        "commentsSeen": _normalize_int(raw.get("commentsSeen"), -1),
        "lastStatus": _normalize_status(raw.get("lastStatus")),
        "lastFingerprint": redact_text(raw.get("lastFingerprint"), 64),
        "lastActionFingerprint": redact_text(
            raw.get("lastActionFingerprint"), 64),
        "lastActionAt": redact_text(raw.get("lastActionAt"), 80),
        "lastActionInfo": _normalize_action_info(raw.get("lastActionInfo")),
        "lastError": redact_text(raw.get("lastError"), ERROR_TEXT_LIMIT),
        "lastErrorCode": redact_text(raw.get("lastErrorCode"), 80),
        "history": _normalize_history(raw.get("history")),
    }


def _parse_rollup_item(item):
    if not isinstance(item, dict):
        return None
    name = _sanitize_check_name(
        item.get("name") or item.get("context") or item.get("title"))
    raw_status = str(item.get("status") or "").strip().upper()
    raw_conclusion = str(item.get("conclusion") or "").strip().upper()
    raw_state = str(item.get("state") or "").strip().upper()
    status = raw_status if raw_status in CHECK_STATUS_VALUES else ""
    conclusion_value = raw_conclusion or raw_state
    conclusion = (
        conclusion_value
        if conclusion_value in CHECK_CONCLUSION_VALUES else ""
    )
    fail_tokens = {raw_conclusion, raw_state, raw_status}
    if fail_tokens & FAIL_CHECK_VALUES:
        category = "failing"
    elif (raw_status in PENDING_CHECK_VALUES or
          raw_state in PENDING_CHECK_VALUES or
          (raw_status == "COMPLETED" and not conclusion_value)):
        category = "pending"
    elif (raw_conclusion in SKIPPED_CHECK_VALUES or
          raw_state in SKIPPED_CHECK_VALUES):
        category = "skipped"
    elif (raw_conclusion in PASS_CHECK_VALUES or
          raw_state in PASS_CHECK_VALUES or
          raw_status in PASS_CHECK_VALUES):
        category = "passing"
    else:
        # 未知结论按 pending 保守处理，避免误报全部通过。
        category = "pending"
    return {
        "name": name,
        "status": status,
        "conclusion": conclusion,
        "category": category,
    }


def _parse_payload(payload):
    if not isinstance(payload, dict):
        raise PrWatchError("gh response must be a JSON object",
                           "gh_invalid_json", 400)
    rollup = payload.get("statusCheckRollup")
    if isinstance(rollup, dict):
        rollup = rollup.get("nodes")
    if not isinstance(rollup, list):
        rollup = []
    checks = _empty_checks()
    failing_checks = []
    for item in rollup:
        parsed = _parse_rollup_item(item)
        if not parsed:
            continue
        checks["total"] += 1
        checks[parsed["category"]] += 1
        if parsed["category"] == "failing" and len(failing_checks) < MAX_FAILING_CHECKS:
            failing_checks.append({
                "name": parsed["name"],
                "status": parsed["status"],
                "conclusion": parsed["conclusion"],
            })
    comments = payload.get("comments")
    reviews = payload.get("reviews")
    return {
        "state": _enum_text(payload.get("state"), PR_STATE_VALUES, "UNKNOWN"),
        "mergeable": _enum_text(
            payload.get("mergeable"), MERGEABLE_VALUES, "UNKNOWN"),
        "mergeStateStatus": _enum_text(
            payload.get("mergeStateStatus"), MERGE_STATE_VALUES, "UNKNOWN"),
        "reviewDecision": _enum_text(
            payload.get("reviewDecision"), REVIEW_DECISION_VALUES, "UNKNOWN"),
        "checks": checks,
        "failingChecks": failing_checks,
        "commentsCount": len(comments) if isinstance(comments, list) else 0,
        "reviewsCount": len(reviews) if isinstance(reviews, list) else 0,
    }


def _observation_fingerprint(status):
    return _fingerprint({
        "state": status.get("state") or "",
        "mergeable": status.get("mergeable") or "",
        "mergeStateStatus": status.get("mergeStateStatus") or "",
        "reviewDecision": status.get("reviewDecision") or "",
        "checks": status.get("checks") or {},
        "failingChecks": status.get("failingChecks") or [],
        "commentsCount": status.get("commentsCount") or 0,
        "reviewsCount": status.get("reviewsCount") or 0,
    })


def _status_summary(status):
    if not isinstance(status, dict):
        return ""
    checks = status.get("checks") or {}
    parts = []
    if status.get("state"):
        parts.append(str(status.get("state")))
    parts.append("checks=%d/%d fail" % (
        int(checks.get("total") or 0), int(checks.get("failing") or 0)))
    if status.get("mergeable"):
        parts.append("merge=%s" % status.get("mergeable"))
    if status.get("reviewDecision"):
        parts.append("review=%s" % status.get("reviewDecision"))
    parts.append("comments=%d" % int(status.get("commentsCount") or 0))
    return redact_text(" · ".join(parts), 300)


def _gh_environment():
    """只保留 gh 工作必要环境变量，不传递 provider token 或 GH_TOKEN。"""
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


def _run_gh_command(gh_path, pr_url, self_state_dir, timeout=None,
                    runner=None, extra_secrets=None):
    """执行单次 gh pr view；返回 (ok, payload, code, error)。"""
    timeout = GH_TIMEOUT_SECONDS if timeout is None else max(0.05, float(timeout))
    command = [
        gh_path, "pr", "view", pr_url, "--json",
        "state,mergeable,mergeStateStatus,reviewDecision,"
        "statusCheckRollup,comments,reviews,headRefName",
    ]
    env = _gh_environment()
    try:
        if runner is not None:
            result = runner(command, env, timeout)
            returncode = int(getattr(result, "returncode", 1))
            raw_stdout = _decode_output(getattr(result, "stdout", ""))
            raw_stderr = _decode_output(getattr(result, "stderr", ""))
            if len(raw_stdout.encode("utf-8", errors="replace")) > MAX_GH_STDOUT_BYTES:
                return (False, None, "gh_output_too_large",
                        "gh_output_too_large: GitHub CLI response exceeded limit")
        else:
            cwd = str(self_state_dir) if Path(self_state_dir).is_dir() else None
            popen_kwargs = {
                "stdin": subprocess.DEVNULL,
                "cwd": cwd,
                "env": env,
                "close_fds": True,
            }
            if os.name != "nt":
                popen_kwargs["start_new_session"] = True
            with tempfile.TemporaryFile() as out_file, \
                    tempfile.TemporaryFile() as err_file:
                popen_kwargs["stdout"] = out_file
                popen_kwargs["stderr"] = err_file
                try:
                    proc = subprocess.Popen(command, **popen_kwargs)
                except OSError:
                    return (False, None, "gh_failed",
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
                        False, None, "gh_timeout",
                        "gh_timeout: GitHub CLI timed out after %ss" %
                        (int(timeout) if timeout >= 1 else timeout),
                    )
                out_file.seek(0)
                raw_out_bytes = out_file.read(MAX_GH_STDOUT_BYTES + 1)
                err_file.seek(0)
                raw_err_bytes = err_file.read(MAX_GH_STDERR_BYTES)
                raw_stdout = _decode_output(raw_out_bytes)
                raw_stderr = _decode_output(raw_err_bytes)
                if len(raw_out_bytes) > MAX_GH_STDOUT_BYTES:
                    return (
                        False, None, "gh_output_too_large",
                        "gh_output_too_large: GitHub CLI response exceeded limit",
                    )
    except subprocess.TimeoutExpired:
        return (
            False, None, "gh_timeout",
            "gh_timeout: GitHub CLI timed out after %ss" %
            (int(timeout) if timeout >= 1 else timeout),
        )
    except Exception:
        return (False, None, "gh_failed", "gh_failed: GitHub CLI execution failed")

    if returncode != 0:
        detail = redact_text(raw_stderr, ERROR_TEXT_LIMIT, extra_secrets)
        message = "gh_failed" + (": " + detail if detail else "")
        return False, None, "gh_failed", message
    stripped = raw_stdout.strip()
    if not stripped:
        return (False, None, "gh_invalid_json",
                "gh_invalid_json: GitHub CLI returned an empty response")
    try:
        payload = json.loads(stripped)
    except ValueError:
        return (False, None, "gh_invalid_json",
                "gh_invalid_json: GitHub CLI returned invalid JSON")
    if not isinstance(payload, dict):
        return (False, None, "gh_invalid_json",
                "gh_invalid_json: GitHub CLI response was not a JSON object")
    return True, payload, "", ""


class PrWatchStore:
    """持久化 PR 看护记录并执行串行轮询、动作判定与协调者提醒。"""

    def __init__(self, state_dir, orchestration=None, code_workspaces=None,
                 wake_coordinator=None, secret_values=None):
        self.state_dir = Path(state_dir).expanduser().resolve()
        self.file = self.state_dir / STATE_FILENAME
        self.orchestration = orchestration
        self.code_workspaces = code_workspaces
        self.wake_coordinator = wake_coordinator
        self.secret_values = secret_values
        self.lock = threading.RLock()
        self._save_version = 0
        self._check_locks = {}
        self._check_locks_guard = threading.Lock()
        self._autopoll_lock = threading.Lock()
        self._autopoll_stop = None
        self._autopoll_thread = None
        self.data = self._load()

    # ---------------------------------------------------------------- 存储

    def _empty(self):
        return {"version": STATE_VERSION, "watches": []}

    def _load(self):
        if self.file.exists():
            try:
                os.chmod(self.file, 0o600)
            except OSError:
                pass
        try:
            raw = json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return self._empty()
        if not isinstance(raw, dict) or raw.get("version") != STATE_VERSION:
            return self._empty()
        out = self._empty()
        rows = raw.get("watches")
        if isinstance(rows, list):
            for item in rows:
                watch = _normalize_watch(item)
                if watch:
                    out["watches"].append(watch)
        return out

    def _save(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".pr-watches-", suffix=".json")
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

    def _find_watch_locked(self, watch_id):
        return next((row for row in self.data.get("watches", [])
                     if row.get("id") == watch_id), None)

    def _watch_lock(self, watch_id):
        with self._check_locks_guard:
            lock = self._check_locks.get(watch_id)
            if lock is None:
                lock = threading.Lock()
                self._check_locks[watch_id] = lock
            return lock

    def _extra_secrets(self, run_id):
        if not run_id or not callable(self.secret_values):
            return []
        try:
            return list(self.secret_values(run_id) or [])
        except Exception:
            return []

    # ------------------------------------------------------------ run 校验

    def _raw_run(self, run_id):
        if not self.orchestration:
            raise PrWatchError("orchestration is not available",
                               "no_orchestration", 503)
        getter = getattr(self.orchestration, "_run", None)
        if not callable(getter):
            raise PrWatchError("orchestration is not available",
                               "no_orchestration", 503)
        lock = getattr(self.orchestration, "lock", None)
        try:
            if lock is not None:
                with lock:
                    run = getter(run_id, include_removed=True)
            else:
                run = getter(run_id, include_removed=True)
        except Exception:
            raise PrWatchError("could not read run", "run_lookup_failed", 503)
        return dict(run) if isinstance(run, dict) else None

    def _run_eligibility_reason(self, run_id):
        run = self._raw_run(run_id)
        if not run:
            return "run_missing"
        if run.get("removed") or run.get("archived"):
            return "run_removed"
        if run.get("mode") != "coordinator" or not run.get("coordinatorCmd"):
            return "run_not_coordinator"
        if run.get("status") in ("paused", "done") or not bool(run.get("auto")):
            return "run_paused"
        return ""

    def _code_run_belongs_to_run(self, run_id, code_run_id):
        run = self._raw_run(run_id)
        if not run:
            return False
        if str(run.get("codeRunId") or "") == code_run_id:
            return True
        nested = run.get("dispatches")
        if isinstance(nested, list):
            for row in nested:
                if (isinstance(row, dict) and
                        str(row.get("codeRunId") or "") == code_run_id):
                    return True
        rows = []
        getter = getattr(self.orchestration, "_all_dispatches", None)
        try:
            if callable(getter):
                rows = list(getter() or [])
            else:
                lock = getattr(self.orchestration, "lock", None)
                data = getattr(self.orchestration, "data", {}) or {}
                if lock is not None:
                    with lock:
                        rows = list(data.get("dispatches") or [])
                else:
                    rows = list(data.get("dispatches") or [])
        except Exception:
            return False
        return any(
            isinstance(row, dict) and
            row.get("runId") == run_id and
            str(row.get("codeRunId") or "") == code_run_id
            for row in rows
        )

    # ---------------------------------------------------------------- 公开

    def public_watch(self, watch):
        return copy.deepcopy(watch)

    def create_watch(self, body):
        body = body if isinstance(body, dict) else {}
        run_id = _validate_run_id(body.get("runId"), "runId")
        run = self._raw_run(run_id)
        if not run:
            raise PrWatchError("run not found", "not_found", 404)
        if run.get("removed") or run.get("archived"):
            raise PrWatchError("run is removed or archived", "run_removed", 409)

        code_run_id = body.get("codeRunId")
        if code_run_id in (None, ""):
            code_run_id = ""
        else:
            code_run_id = _validate_run_id(code_run_id, "codeRunId")

        body_pr_raw = body.get("prUrl")
        body_pr_url = ""
        if body_pr_raw not in (None, ""):
            body_pr_url = validate_pr_url(body_pr_raw)

        code_run = None
        code_pr_url = ""
        branch = ""
        if code_run_id:
            if not self.code_workspaces:
                raise PrWatchError("code workspace backend is not available",
                                   "no_code_workspace", 503)
            try:
                code_run = self.code_workspaces.get_run(code_run_id)
            except Exception as exc:
                if getattr(exc, "code", "") == "not_found":
                    raise PrWatchError("code run not found", "not_found", 404)
                raise PrWatchError("could not read code run",
                                   "code_run_unavailable", 503)
            if not isinstance(code_run, dict):
                raise PrWatchError("code run not found", "not_found", 404)
            if not self._code_run_belongs_to_run(run_id, code_run_id):
                raise PrWatchError(
                    "codeRunId does not belong to runId",
                    "code_run_mismatch", 409)
            branch = _clean_branch(code_run.get("branch"))
            raw_code_pr = code_run.get("prUrl")
            if raw_code_pr not in (None, ""):
                code_pr_url = validate_pr_url(raw_code_pr)
            if body_pr_url and code_pr_url and body_pr_url != code_pr_url:
                raise PrWatchError(
                    "prUrl does not match the code run pull request",
                    "pr_url_mismatch", 400)
            if not body_pr_url and not code_pr_url:
                raise PrWatchError(
                    "code run has no pull request URL",
                    "pr_not_created", 409)
        pr_url = body_pr_url or code_pr_url
        if not pr_url:
            raise PrWatchError("prUrl is required", "bad_pr_url", 400)
        pr_url = validate_pr_url(pr_url)

        with self.lock:
            existing = next(
                (row for row in self.data["watches"]
                 if row.get("runId") == run_id and row.get("prUrl") == pr_url),
                None,
            )
            if existing:
                return self.public_watch(existing), True
            now = utc_now()
            watch = _new_watch(
                "pw-" + secrets.token_hex(6),
                run_id,
                code_run_id,
                pr_url,
                branch,
                now,
            )
            self.data["watches"].append(watch)
            self._save()
            return self.public_watch(watch), False

    def list_watches(self, run_id=""):
        if run_id not in (None, ""):
            run_id = _validate_run_id(run_id, "runId")
        else:
            run_id = ""
        with self.lock:
            rows = [
                self.public_watch(row) for row in self.data["watches"]
                if not run_id or row.get("runId") == run_id
            ]
        rows.sort(
            key=lambda row: (row.get("createdAt") or "", row.get("id") or ""),
            reverse=True,
        )
        return rows

    def get_watch(self, watch_id):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            return self.public_watch(watch)

    def toggle_watch(self, watch_id, body):
        body = body if isinstance(body, dict) else {}
        enabled = body.get("enabled")
        if not isinstance(enabled, bool):
            raise PrWatchError("enabled must be a boolean",
                               "bad_enabled", 400)
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            if watch.get("enabled") != enabled:
                watch["enabled"] = enabled
                watch["updatedAt"] = utc_now()
                self._save()
            return self.public_watch(watch)

    def delete_watch(self, watch_id):
        with self.lock:
            for index, watch in enumerate(self.data["watches"]):
                if watch.get("id") == watch_id:
                    self.data["watches"].pop(index)
                    self._save()
                    return
        raise PrWatchError("watch not found", "not_found", 404)

    # ---------------------------------------------------------------- 轮询

    def _resolve_gh(self, gh_bin=None):
        requested = str(gh_bin or os.environ.get("AO_GH_BIN") or "").strip()
        if requested:
            found = shutil.which(requested)
        else:
            found = shutil.which("gh")
        return found or ""

    def _append_history_locked(self, watch, entry):
        watch.setdefault("history", []).append(entry)
        if len(watch["history"]) > HISTORY_LIMIT:
            watch["history"] = watch["history"][-HISTORY_LIMIT:]

    def _action_fingerprint(self, status, failing_names, conflict,
                            changes_requested, comments_seen):
        return _fingerprint({
            "failing": sorted(set(failing_names))[:MAX_FAILING_CHECKS],
            "failingCount": int((status.get("checks") or {}).get("failing") or 0),
            "conflict": bool(conflict),
            "changesRequested": bool(changes_requested),
            "commentsSeen": int(comments_seen),
        })

    def _build_message(self, watch, status, failing_names, conflict,
                       changes_requested, new_comments):
        parts = []
        if failing_names:
            names = "、".join(failing_names[:12])
            if len(failing_names) > 12:
                names += " 等 %d 项" % len(failing_names)
            parts.append("失败检查（%d）：%s" % (
                int((status.get("checks") or {}).get("failing") or 0),
                names))
        if conflict:
            parts.append("合并冲突")
        if changes_requested:
            parts.append("审阅要求修改")
        if new_comments > 0:
            parts.append("新增评论 %d 条" % new_comments)
        lines = ["PR 看护提醒：", "PR：" + watch.get("prUrl", "")]
        branch = watch.get("branch") or ""
        if branch:
            lines.append("分支：" + branch)
        lines.append("需要处理：" + "；".join(parts) + "。")
        lines.append(
            "请不要自动合并 PR；请通过任务派 Worker 修复并 push 更新 PR，"
            "处理后简短汇报。")
        text = "\n".join(lines)
        return text[:4000]

    def _fail_check_locked(self, watch, now, next_polls, code, error,
                           secret_list):
        detail = redact_text(error, ERROR_TEXT_LIMIT, secret_list)
        if not detail or detail == code:
            combined = code
        elif detail.startswith(code + ":"):
            combined = detail
        else:
            combined = code + ": " + detail
        safe_error = redact_text(combined, ERROR_TEXT_LIMIT, secret_list)
        watch["polls"] = next_polls
        watch["lastPollAt"] = now
        watch["updatedAt"] = now
        watch["lastError"] = safe_error or code
        watch["lastErrorCode"] = code
        watch["lastActionInfo"] = {
            "triggered": False,
            "reason": code,
            "messageId": "",
            "fingerprint": "",
        }
        self._append_history_locked(watch, {
            "at": now,
            "ok": False,
            "actionTriggered": False,
            "error": safe_error or code,
        })
        self._save()
        action = {"triggered": False, "reason": code}
        return {
            "watch": self.public_watch(watch),
            "check": {
                "ok": False,
                "code": code,
                "error": safe_error or code,
                "observed": copy.deepcopy(watch.get("lastStatus") or _empty_status()),
                "action": action,
            },
        }

    def run_check(self, watch_id, gh_bin=None, runner=None, timeout=None):
        with self.lock:
            if not self._find_watch_locked(watch_id):
                raise PrWatchError("watch not found", "not_found", 404)
        lock = self._watch_lock(watch_id)
        with lock:
            with self.lock:
                watch = self._find_watch_locked(watch_id)
                if not watch:
                    raise PrWatchError("watch not found", "not_found", 404)
                pr_url = watch["prUrl"]
                run_id = watch["runId"]
            secret_list = self._extra_secrets(run_id)
            gh_path = self._resolve_gh(gh_bin)
            if not gh_path and runner is None:
                with self.lock:
                    watch = self._find_watch_locked(watch_id)
                    if not watch:
                        raise PrWatchError("watch not found", "not_found", 404)
                    now = utc_now()
                    return self._fail_check_locked(
                        watch, now, int(watch.get("polls") or 0) + 1,
                        "gh_missing",
                        "GitHub CLI (gh) is not installed or not executable",
                        secret_list,
                    )
            if not gh_path:
                gh_path = str(gh_bin or os.environ.get("AO_GH_BIN") or "gh")
            poll_ok, payload, code, error = _run_gh_command(
                gh_path,
                pr_url,
                self.state_dir,
                timeout=timeout,
                runner=runner,
                extra_secrets=secret_list,
            )
            if not poll_ok:
                with self.lock:
                    watch = self._find_watch_locked(watch_id)
                    if not watch:
                        raise PrWatchError("watch not found", "not_found", 404)
                    now = utc_now()
                    return self._fail_check_locked(
                        watch, now, int(watch.get("polls") or 0) + 1,
                        code, error, secret_list)
            try:
                status = _parse_payload(payload)
            except PrWatchError as exc:
                with self.lock:
                    watch = self._find_watch_locked(watch_id)
                    if not watch:
                        raise PrWatchError("watch not found", "not_found", 404)
                    now = utc_now()
                    return self._fail_check_locked(
                        watch, now, int(watch.get("polls") or 0) + 1,
                        exc.code, str(exc), secret_list)

            wake_run_id = ""
            result = None
            with self.lock:
                watch = self._find_watch_locked(watch_id)
                if not watch:
                    raise PrWatchError("watch not found", "not_found", 404)
                now = utc_now()
                next_polls = int(watch.get("polls") or 0) + 1
                watch["polls"] = next_polls
                watch["lastPollAt"] = now
                watch["updatedAt"] = now
                watch["lastError"] = ""
                watch["lastErrorCode"] = ""
                watch["lastStatus"] = status
                watch["lastFingerprint"] = _observation_fingerprint(status)

                checks = status.get("checks") or _empty_checks()
                failing_names = [
                    row.get("name") or "check"
                    for row in (status.get("failingChecks") or [])
                ]
                failing = int(checks.get("failing") or 0) > 0
                conflict = (
                    status.get("mergeable") == "CONFLICTING" or
                    status.get("mergeStateStatus") in ("DIRTY", "CONFLICTING")
                )
                changes_requested = (
                    status.get("reviewDecision") == "CHANGES_REQUESTED")

                first_poll = int(watch.get("commentsSeen", -1)) < 0
                comments_count = int(status.get("commentsCount") or 0)
                old_seen = int(watch.get("commentsSeen", -1))
                if first_poll:
                    new_comments = 0
                else:
                    new_comments = max(0, comments_count - old_seen)

                actionable = bool(
                    failing or conflict or changes_requested or
                    new_comments > 0)
                if first_poll:
                    watch["commentsSeen"] = comments_count

                if not actionable:
                    if not first_poll:
                        watch["commentsSeen"] = comments_count
                    watch["lastActionFingerprint"] = ""
                    watch["lastActionInfo"] = {
                        "triggered": False,
                        "reason": "no_action",
                        "messageId": "",
                        "fingerprint": "",
                    }
                    self._append_history_locked(watch, {
                        "at": now,
                        "ok": True,
                        "status": _status_summary(status),
                        "actionTriggered": False,
                    })
                    self._save()
                    result = {
                        "watch": self.public_watch(watch),
                        "check": {
                            "ok": True,
                            "observed": copy.deepcopy(status),
                            "action": {
                                "triggered": False,
                                "reason": "no_action",
                            },
                        },
                    }
                else:
                    candidate_seen = (
                        comments_count if new_comments > 0
                        else int(watch.get("commentsSeen", comments_count))
                    )
                    action_fp = self._action_fingerprint(
                        status, failing_names, conflict, changes_requested,
                        candidate_seen)
                    blocked_reason = (
                        self._run_eligibility_reason(run_id)
                        if watch.get("enabled", True) else ""
                    )

                    if not watch.get("enabled", True):
                        watch["lastActionInfo"] = {
                            "triggered": False,
                            "reason": "watch_paused",
                            "messageId": "",
                            "fingerprint": action_fp,
                        }
                        self._append_history_locked(watch, {
                            "at": now,
                            "ok": True,
                            "status": _status_summary(status),
                            "actionTriggered": False,
                        })
                        self._save()
                        result = {
                            "watch": self.public_watch(watch),
                            "check": {
                                "ok": True,
                                "observed": copy.deepcopy(status),
                                "action": {
                                    "triggered": False,
                                    "reason": "watch_paused",
                                    "fingerprint": action_fp,
                                },
                            },
                        }
                    elif blocked_reason:
                        watch["lastActionInfo"] = {
                            "triggered": False,
                            "reason": blocked_reason,
                            "messageId": "",
                            "fingerprint": action_fp,
                        }
                        self._append_history_locked(watch, {
                            "at": now,
                            "ok": True,
                            "status": _status_summary(status),
                            "actionTriggered": False,
                        })
                        self._save()
                        result = {
                            "watch": self.public_watch(watch),
                            "check": {
                                "ok": True,
                                "observed": copy.deepcopy(status),
                                "action": {
                                    "triggered": False,
                                    "reason": blocked_reason,
                                    "fingerprint": action_fp,
                                },
                            },
                        }
                    elif action_fp == watch.get("lastActionFingerprint"):
                        if new_comments > 0:
                            watch["commentsSeen"] = comments_count
                        watch["lastActionInfo"] = {
                            "triggered": False,
                            "reason": "duplicate",
                            "messageId": "",
                            "fingerprint": action_fp,
                        }
                        self._append_history_locked(watch, {
                            "at": now,
                            "ok": True,
                            "status": _status_summary(status),
                            "actionTriggered": False,
                        })
                        self._save()
                        result = {
                            "watch": self.public_watch(watch),
                            "check": {
                                "ok": True,
                                "observed": copy.deepcopy(status),
                                "action": {
                                    "triggered": False,
                                    "reason": "duplicate",
                                    "fingerprint": action_fp,
                                },
                            },
                        }
                    else:
                        blocked_reason = self._run_eligibility_reason(run_id)
                        if blocked_reason:
                            watch["lastActionInfo"] = {
                                "triggered": False,
                                "reason": blocked_reason,
                                "messageId": "",
                                "fingerprint": action_fp,
                            }
                            self._append_history_locked(watch, {
                                "at": now,
                                "ok": True,
                                "status": _status_summary(status),
                                "actionTriggered": False,
                            })
                            self._save()
                            result = {
                                "watch": self.public_watch(watch),
                                "check": {
                                    "ok": True,
                                    "observed": copy.deepcopy(status),
                                    "action": {
                                        "triggered": False,
                                        "reason": blocked_reason,
                                        "fingerprint": action_fp,
                                    },
                                },
                            }
                        else:
                            # requestId 仍为 prwatch:<watchId>:<16hex>。hash 同时包含
                            # 动作指纹与本轮 polls 序号：崩溃重试时状态未推进，键不变；
                            # 恢复后同故障复发会有新 polls，从而真正产生新提醒。
                            delivery_hash = _fingerprint({
                                "actionFingerprint": action_fp,
                                "poll": next_polls,
                            })
                            request_id = "prwatch:%s:%s" % (
                                watch["id"], delivery_hash)
                            message_text = self._build_message(
                                watch, status, failing_names, conflict,
                                changes_requested, new_comments)
                            enqueue_body = {
                                "target": "coordinator",
                                "mode": "queue",
                                "priority": "high",
                                "text": message_text,
                                "createdBy": "pr-watch",
                                "source": "pr-watch",
                                "requestId": request_id,
                            }
                            message = None
                            enqueue_error = None
                            try:
                                message = self.orchestration.enqueue_message(
                                    run_id, enqueue_body)
                            except Exception as exc:
                                enqueue_error = exc

                            if enqueue_error is not None:
                                blocked_reason = self._run_eligibility_reason(
                                    run_id)
                                if blocked_reason:
                                    watch["lastActionInfo"] = {
                                        "triggered": False,
                                        "reason": blocked_reason,
                                        "messageId": "",
                                        "fingerprint": action_fp,
                                    }
                                    self._append_history_locked(watch, {
                                        "at": now,
                                        "ok": True,
                                        "status": _status_summary(status),
                                        "actionTriggered": False,
                                    })
                                    self._save()
                                    result = {
                                        "watch": self.public_watch(watch),
                                        "check": {
                                            "ok": True,
                                            "observed": copy.deepcopy(status),
                                            "action": {
                                                "triggered": False,
                                                "reason": blocked_reason,
                                                "fingerprint": action_fp,
                                            },
                                        },
                                    }
                                else:
                                    error_code = "notify_failed"
                                    safe_error = redact_text(
                                        error_code + ": " +
                                        str(enqueue_error),
                                        ERROR_TEXT_LIMIT,
                                        secret_list,
                                    )
                                    watch["lastError"] = safe_error
                                    watch["lastErrorCode"] = error_code
                                    watch["lastActionInfo"] = {
                                        "triggered": False,
                                        "reason": error_code,
                                        "messageId": "",
                                        "fingerprint": action_fp,
                                    }
                                    self._append_history_locked(watch, {
                                        "at": now,
                                        "ok": False,
                                        "status": _status_summary(status),
                                        "actionTriggered": False,
                                        "error": safe_error,
                                    })
                                    self._save()
                                    result = {
                                        "watch": self.public_watch(watch),
                                        "check": {
                                            "ok": False,
                                            "code": error_code,
                                            "error": safe_error,
                                            "observed": copy.deepcopy(status),
                                            "action": {
                                                "triggered": False,
                                                "reason": error_code,
                                                "fingerprint": action_fp,
                                            },
                                        },
                                    }
                            else:
                                message = message if isinstance(message, dict) else {}
                                message_id = str(message.get("id") or "")
                                replayed = bool(message.get("replayed"))
                                watch["commentsSeen"] = candidate_seen
                                watch["lastActionFingerprint"] = action_fp
                                if replayed:
                                    watch["lastActionInfo"] = {
                                        "triggered": False,
                                        "reason": "duplicate",
                                        "messageId": message_id,
                                        "fingerprint": action_fp,
                                    }
                                    action = {
                                        "triggered": False,
                                        "reason": "duplicate",
                                        "fingerprint": action_fp,
                                        "messageId": message_id,
                                    }
                                    wake_run_id = run_id
                                else:
                                    watch["lastActionAt"] = now
                                    watch["lastActionInfo"] = {
                                        "triggered": True,
                                        "reason": "notified",
                                        "messageId": message_id,
                                        "fingerprint": action_fp,
                                    }
                                    action = {
                                        "triggered": True,
                                        "reason": "notified",
                                        "fingerprint": action_fp,
                                        "messageId": message_id,
                                    }
                                    wake_run_id = run_id
                                self._append_history_locked(watch, {
                                    "at": now,
                                    "ok": True,
                                    "status": _status_summary(status),
                                    "actionTriggered": not replayed,
                                })
                                self._save()
                                result = {
                                    "watch": self.public_watch(watch),
                                    "check": {
                                        "ok": True,
                                        "observed": copy.deepcopy(status),
                                        "action": action,
                                    },
                                }
            if wake_run_id and callable(self.wake_coordinator):
                try:
                    self.wake_coordinator(wake_run_id)
                except Exception:
                    pass
            return result

    # ------------------------------------------------------------ 后台轮询

    def _autopoll_loop(self, stop_event, interval):
        while not stop_event.is_set():
            with self.lock:
                ids = [
                    row.get("id") for row in self.data.get("watches", [])
                    if row.get("enabled")
                ]
            for watch_id in ids:
                if stop_event.is_set():
                    break
                if not watch_id:
                    continue
                try:
                    self.run_check(watch_id)
                except PrWatchError:
                    continue
                except Exception as exc:
                    self._record_autopoll_error(watch_id, exc)
            if stop_event.wait(interval):
                break

    def _record_autopoll_error(self, watch_id, exc):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                return
            now = utc_now()
            message = redact_text(
                "autopoll_failed: " + str(exc),
                ERROR_TEXT_LIMIT,
                self._extra_secrets(watch.get("runId")),
            )
            watch["lastError"] = message
            watch["lastErrorCode"] = "autopoll_failed"
            watch["updatedAt"] = now
            self._append_history_locked(watch, {
                "at": now,
                "ok": False,
                "actionTriggered": False,
                "error": message,
            })
            try:
                self._save()
            except Exception:
                pass

    def autopoll_enabled_from_env(self):
        raw = str(os.environ.get("AO_PR_WATCH_AUTOPOLL") or "").strip().lower()
        return raw not in AUTOPOLL_DISABLED_VALUES

    def autopoll_interval_from_env(self):
        raw = str(os.environ.get("AO_PR_WATCH_INTERVAL") or "").strip()
        if not raw:
            return DEFAULT_POLL_INTERVAL
        try:
            value = float(raw)
        except ValueError:
            return DEFAULT_POLL_INTERVAL
        return max(MIN_POLL_INTERVAL, min(MAX_POLL_INTERVAL, value))

    def start_autopoll(self, interval=None):
        if interval is None and not self.autopoll_enabled_from_env():
            return None
        if interval is None:
            interval = self.autopoll_interval_from_env()
        interval = max(MIN_POLL_INTERVAL, min(MAX_POLL_INTERVAL, float(interval)))
        with self._autopoll_lock:
            if self._autopoll_thread and self._autopoll_thread.is_alive():
                return self._autopoll_thread
            stop_event = threading.Event()
            thread = threading.Thread(
                target=self._autopoll_loop,
                args=(stop_event, interval),
                name="ao-pr-watch-autopoll",
                daemon=True,
            )
            self._autopoll_stop = stop_event
            self._autopoll_thread = thread
            thread.start()
            return thread

    def stop_autopoll(self, timeout=2.0):
        with self._autopoll_lock:
            stop_event = self._autopoll_stop
            thread = self._autopoll_thread
            if stop_event is not None:
                stop_event.set()
        if (thread is not None and thread.is_alive() and
                thread is not threading.current_thread()):
            thread.join(timeout=max(0.0, float(timeout)))
        with self._autopoll_lock:
            if self._autopoll_thread is thread:
                self._autopoll_thread = None
                self._autopoll_stop = None

