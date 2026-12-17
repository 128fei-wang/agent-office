#!/usr/bin/env python3
"""Read-only data and data-source health checks for Agent Office.

The module intentionally does not import ``bridge.py``: importing the bridge
has side effects (including state recovery and file writes).  Every check here
only reads local files, inspects processes without signalling them, and runs a
small allow-list of read-only git/version commands with short timeouts.
"""
from __future__ import annotations

import datetime
import json
import os
import re
import socket
import sqlite3
import stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

try:
    import local_agents
except Exception:  # local capability detection is optional
    local_agents = None


REPORT_VERSION = "1"
MAX_JSON_BYTES = 64 * 1024 * 1024
MAX_SCAN_BYTES = 5 * 1024 * 1024
MAX_BRIDGE_STATE_BYTES = 50 * 1024 * 1024
MAX_REMOTE_HOSTS_BYTES = 50 * 1024 * 1024
MAX_EVIDENCE_JSON_BYTES = 50 * 1024 * 1024
MAX_SQLITE_BYTES = 200 * 1024 * 1024
SQLITE_COPY_CHUNK_BYTES = 1024 * 1024
SQLITE_BUSY_TIMEOUT_MS = 5000
SQLITE_CHECK_TIMEOUT_SECONDS = 10.0
MAX_ISSUES = 100
GIT_TIMEOUT_SECONDS = 3.0
AGENT_VERSION_TIMEOUT_SECONDS = 8.0
NETWORK_TIMEOUT_SECONDS = 3.0
BRIDGE_TIMEOUT_SECONDS = 3.0

SQLITE_DB_FILENAME = "agent-office.db"
SQLITE_SIDECAR_SUFFIXES = ("-wal", "-shm", "-journal")
SQLITE_JOURNAL_MODES = (
    "delete", "truncate", "persist", "memory", "wal", "off",
)
REMOTE_HOST_FIELD_SHAPES = {
    "version": "integer",
    "server": "object",
    "pairingCodes": "array",
    "devices": "array",
    "sessions": "array",
    "hosts": "array",
    "pendingPairings": "array",
    "projectSetups": "object",
    "relayJobs": "object",
}
JSON_TYPE_KEYS = (
    "object", "array", "string", "number", "boolean", "null",
)

RUN_STATUSES = ("ready", "running", "paused", "done")
TASK_STATUSES = (
    "pending", "ready", "dispatched", "review", "racing",
    "done", "failed", "blocked",
)
DISPATCH_STATUSES = (
    "queued", "starting", "running", "idle", "waiting", "waiting_input",
    "waiting_approval", "completed", "failed", "stopped", "superseded",
    "released", "archived", "cancelled", "canceled",
)
DISPATCH_ACTIVE = ("queued", "starting", "running")
DISPATCH_TERMINAL = ("completed", "failed", "stopped", "superseded")
GATE_KINDS = ("question", "approval", "push")
GATE_STATUSES = ("open", "resolved")
MESSAGE_MODES = ("queue", "immediate", "interrupt")
MESSAGE_STATUSES = ("queued", "delivering", "delivered", "cancelled", "failed")
MESSAGE_PRIORITIES = ("low", "normal", "high", "urgent")
PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
COORDINATOR_STATUSES = ("idle", "working", "waking")
COORDINATOR_SESSION_STATUSES = (
    "", "starting", "running", "running_unverified", "stopping", "stopped",
    "exited", "exited_unknown", "released", "start_failed", "failed",
)

CODE_RUN_STATUSES = (
    "starting", "queued", "running", "waiting_approval", "done",
    "committed", "failed", "stopped",
)
CODE_ACTIVE_STATUSES = ("starting", "queued", "running", "waiting_approval")
CODE_PROCESS_STATUSES = ("starting", "queued", "running")
PROJECT_MODES = ("git", "folder")
WORKTREE_MODES = ("new-top-level", "new-child", "reuse", "folder")
WORKTREE_STATES = ("present", "retained", "released", "missing", "folder")
SETUP_STATUSES = (
    "not_configured", "pending", "running", "succeeded", "failed", "skipped",
    "reused_worktree",
)

_SESSION_ID_RE = re.compile(r"^sess-[A-Za-z0-9_-]{4,120}$")
_AGENT_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{4,200}$")
_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
_PROVIDER_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_URL_USERINFO_RE = re.compile(
    r"(?i)([a-z][a-z0-9+.-]*://)([^/\s@]+)@")
_BEARER_RE = re.compile(
    r"(?i)\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}")
_AUTHORIZATION_RE = re.compile(
    r"(?i)\b(Authorization\s*[:=]\s*)([^\r\n,;]+)")
_SENSITIVE_QUERY_RE = re.compile(
    r"(?i)([?&](?:token|api[_-]?key|key|secret|password|passwd|pass|"
    r"auth|access[_-]?token)=)[^&#\s]+")
_PLACEHOLDER_VALUES = {
    "your-api-key", "your_api_key", "your-key", "changeme", "change-me",
    "replace-me", "replace_with_your_key", "todo", "none", "null", "key",
    "api-key", "example", "placeholder", "xxx",
}
_SECRET_KEY_RE = re.compile(
    r"(?i)(api[_-]?key|token|secret|password|passwd|authorization|auth[_-]?key)$")
_TEXT_EXTENSIONS = {
    ".json", ".log", ".txt", ".ndjson", ".out", ".err", ".md", ".yaml",
    ".yml", ".toml", ".ini", ".conf", ".csv",
}
_BINARY_EXTENSIONS = {
    ".db", ".db-wal", ".db-shm", ".sqlite", ".sqlite3", ".key", ".png",
    ".jpg", ".jpeg", ".gif", ".pdf", ".zip", ".gz", ".tar", ".mp4", ".mov",
    ".webp", ".ico", ".woff", ".woff2",
}
_TIMESTAMP_KEY_RE = re.compile(r"(?:At|_at)$|^at$")
_STATUS_RANK = {"skip": 0, "ok": 1, "warn": 2, "error": 3}
_SAFE_STATUS_ORDER = ("ok", "warn", "error", "skip")

_BROWSER_STATUSES = ("ok", "warn", "error")
_BROWSER_CHECK_STATUSES = ("ok", "warn", "error", "skip")
_BROWSER_COUNT_KEYS = (
    "runs", "tasks", "dispatches", "messages", "queueMessages",
    "queuedMessages", "deliveringMessages", "gates", "handoffs",
    "activeRuns", "activeTasks", "activeDispatches", "openGates",
    "workspaces", "setupRuns", "ok", "warn", "error", "skip", "total",
)
_BROWSER_DETAIL_INT_KEYS = (
    "count", "availableCount", "usableKeyCount", "placeholderKeyCount",
    "scannedFiles", "skippedFiles", "secretCount", "orphanCount",
    "sizeBytes", "sidecarCount", "tableCount", "rowCount", "keyCount",
    "shapeIssueCount", "totalBytes", "presentCount", "jsonValidCount",
    "missingCount", "invalidFileCount",
)
_BROWSER_DETAIL_MODE_KEYS = (
    "mode", "fileMode", "directoryMode", "stateDirMode",
)
_BROWSER_JSON_TYPE_KEYS = JSON_TYPE_KEYS
_BROWSER_QUICK_CHECK_VALUES = ("ok", "failed", "skipped")
_BROWSER_JOURNAL_MODES = SQLITE_JOURNAL_MODES + ("unknown",)
_BROWSER_PATH_STOP = r"\r\n\"'<>|,;()，。；：！？（）【】、《》、"
_BROWSER_QUOTED_PATH_RE = re.compile(
    r"""(?i)(["'])(?:(?:[a-z]:[\\/])|"""
    r"""(?:/(?:Users|home|private|tmp|var|Volumes|root|mnt|opt|etc|"""
    r"""workspace|app)/)|(?:~/)|(?:file://))[^"']*\1"""
)
_BROWSER_FILE_URL_RE = re.compile(
    r"(?i)\bfile://[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%?-]*")
_BROWSER_URL_RE = re.compile(
    r"(?i)\b[a-z][a-z0-9+.-]*://[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%?-]+")
_BROWSER_WINDOWS_PATH_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_.:-])[A-Za-z]:[\\/][^" +
    _BROWSER_PATH_STOP + r"]*")
_BROWSER_UNC_PATH_RE = re.compile(
    r"\\\\[^" + _BROWSER_PATH_STOP + r"\\]+\\[^" +
    _BROWSER_PATH_STOP + r"]+")
_BROWSER_TILDE_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_.:-])~/[^" + _BROWSER_PATH_STOP + r"]*")
_BROWSER_POSIX_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_.:/-])/(?:[^" + _BROWSER_PATH_STOP + r"]+/)+[^" +
    _BROWSER_PATH_STOP + r"]*")
_BROWSER_ABS_ROOT_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_.:/-])/"
    r"(?:Users|home|private|tmp|var|Volumes|root|mnt|opt|etc|workspace|app)"
    r"(?![A-Za-z0-9_-])[^" + _BROWSER_PATH_STOP + r"]*")
_BROWSER_SCP_REMOTE_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_.-])[A-Za-z0-9._-]+"
    r"(?::[^@\s\"'<>|,;()]+)?@"
    r"[A-Za-z0-9.-]+:[^" + _BROWSER_PATH_STOP + r"]+")
_BROWSER_BARE_USERINFO_RE = re.compile(
    r"(?i)\b[A-Za-z0-9._-]+:[^@\s\"'<>|,;()]+@[A-Za-z0-9.-]+[^" +
    _BROWSER_PATH_STOP + r"]*")
_BROWSER_AUTHORIZATION_RE = re.compile(
    r"(?i)\bAuthorization\s*[:=]\s*[^\r\n,;]+")
_BROWSER_AUTH_RE = re.compile(
    r"(?i)\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}")
_BROWSER_SECRET_KEY_RE = re.compile(
    r"(?i)(?:api[_-]?key|token|secret|password|passwd|authorization|"
    r"auth[_-]?key|private[_-]?key|username|user)")
_BROWSER_SECRET_ASSIGN_RE = re.compile(
    r"""(?i)\b["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|"""
    r"""auth[_-]?token|secret[_-]?key|private[_-]?key|client[_-]?secret|"""
    r"""token|secret|password|passwd|authorization|username|user)"""
    r"""["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)""")
_BROWSER_TOKEN_SHAPE_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_-])(?:"
    r"sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9]{8,}|"
    r"gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|"
    r"xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|"
    r"AIza[0-9A-Za-z_-]{16,})(?![A-Za-z0-9_-])")
_BROWSER_LONG_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_-]{24,}={0,2}"
    r"(?![A-Za-z0-9+/_=-])")
_BROWSER_JWT_RE = re.compile(
    r"\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b")


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).replace(
        microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def _mtime_iso(value):
    try:
        return datetime.datetime.fromtimestamp(
            float(value), datetime.timezone.utc
        ).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (OSError, OverflowError, TypeError, ValueError):
        return ""


def _text(value, limit=1000):
    return str(value or "").strip()[:limit]


def _parse_timestamp(value):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError("boolean is not a timestamp")
    if isinstance(value, (int, float)):
        try:
            return datetime.datetime.fromtimestamp(
                float(value), datetime.timezone.utc)
        except (OSError, OverflowError, ValueError):
            raise ValueError("timestamp is out of range")
    raw = str(value).strip()
    if not raw:
        return None
    if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", raw):
        try:
            return datetime.datetime.fromtimestamp(
                float(raw), datetime.timezone.utc)
        except (OSError, OverflowError, ValueError):
            raise ValueError("timestamp is out of range")
    try:
        parsed = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("timestamp must be ISO-8601 or Unix epoch seconds")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.astimezone(datetime.timezone.utc)


def _parse_timestamp_safe(value):
    try:
        return _parse_timestamp(value)
    except ValueError:
        return None


def _collect_secret_strings(value, out, *, in_providers=False):
    """Collect secret-like values without retaining contextual file content."""
    if isinstance(value, dict):
        for key, item in value.items():
            key_text = str(key or "")
            if isinstance(item, str):
                if in_providers and _SECRET_KEY_RE.search(key_text):
                    candidate = item.strip()
                    if candidate:
                        out.add(candidate)
                elif not in_providers and _SECRET_KEY_RE.search(key_text):
                    candidate = item.strip()
                    if candidate:
                        out.add(candidate)
            else:
                _collect_secret_strings(item, out, in_providers=in_providers)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _collect_secret_strings(item, out, in_providers=in_providers)


def _provider_entries(raw):
    """Return (entries_dict, error) for the real providers.json shapes."""
    if not isinstance(raw, dict):
        return {}, "providers.json 顶层必须是 JSON 对象"
    wrapped = raw.get("providers")
    if isinstance(wrapped, dict):
        return wrapped, ""
    # Match bridge.load_provider_overrides(): only a dict "providers" wrapper
    # is unwrapped; otherwise the top-level object is the override map.
    return raw, ""


def _load_json_file_detailed(path, *, max_bytes=MAX_JSON_BYTES):
    """Read bounded JSON once.

    Return ``(status, data, error_message, size_bytes)`` where status is one
    of ``ok``, ``missing``, ``oversized`` or ``error``.  File contents are
    never echoed in error messages.
    """
    try:
        info = path.stat()
    except FileNotFoundError:
        return "missing", None, "", 0
    except OSError as exc:
        return "error", None, "无法读取 %s：%s" % (
            path.name, type(exc).__name__), 0
    size = max(0, int(info.st_size))
    if not stat.S_ISREG(info.st_mode):
        return "error", None, "%s 不是普通文件" % path.name, size
    if info.st_size > max_bytes:
        return (
            "oversized", None,
            "%s 超过安全读取上限（%d bytes）" % (path.name, max_bytes),
            size,
        )
    try:
        with path.open("rb") as handle:
            raw_bytes = handle.read(max_bytes + 1)
    except OSError as exc:
        return "error", None, "无法读取 %s：%s" % (
            path.name, type(exc).__name__), size
    if len(raw_bytes) > max_bytes:
        return (
            "oversized", None,
            "%s 超过安全读取上限（%d bytes）" % (path.name, max_bytes),
            size,
        )
    try:
        raw = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return "error", None, "%s 不是有效 UTF-8 文本" % path.name, size
    try:
        return "ok", json.loads(raw), "", size
    except json.JSONDecodeError as exc:
        return (
            "error", None,
            "%s 第 %d 行第 %d 列 JSON 解析失败：%s"
            % (path.name, exc.lineno, exc.colno, exc.msg),
            size,
        )
    except (TypeError, ValueError, RecursionError) as exc:
        return "error", None, "%s JSON 解析失败：%s" % (
            path.name, type(exc).__name__), size


def _load_json_file(path, *, max_bytes=MAX_JSON_BYTES):
    """Read JSON once; return (state, data, error_message)."""
    status, data, error, _size = _load_json_file_detailed(
        path, max_bytes=max_bytes)
    if status == "oversized":
        return "error", None, error
    return status, data, error


def _resolve_providers_path(state_dir, home_dir):
    """Bridge reads <state_dir>/providers.json; fall back to HOME's default.

    Precedence:
      1. <state_dir>/providers.json
      2. <home>/.agent-office/providers.json
    """
    candidates = [state_dir / "providers.json"]
    if home_dir is not None:
        fallback = home_dir / ".agent-office" / "providers.json"
        if fallback != candidates[0]:
            candidates.append(fallback)
    for candidate in candidates:
        if candidate.exists():
            return candidate, candidates
    return candidates[0], candidates


def _url_host_summary(value):
    """Return scheme://host[:port], stripping userinfo, path and query."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return ""
        host = parsed.hostname
        if ":" in host and not host.startswith("["):
            host = "[" + host + "]"
        port = parsed.port
    except ValueError:
        return ""
    authority = host + (":" + str(port) if port else "")
    return parsed.scheme + "://" + authority


def _redact_remote_url(value):
    """Redact credentials and query tokens from a Git/HTTP remote URL."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    if "://" not in raw and "@" in raw:
        host_path = raw.rsplit("@", 1)[1]
        host_path = host_path.split("?", 1)[0].split("#", 1)[0]
        return "[redacted]@" + host_path
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return "[redacted-url]"
    if parsed.scheme and parsed.netloc:
        try:
            hostname = parsed.hostname or ""
            port = parsed.port
        except ValueError:
            return "[redacted-url]"
        host = hostname
        if ":" in host and not host.startswith("["):
            host = "[" + host + "]"
        if port:
            host += ":" + str(port)
        had_userinfo = bool(parsed.username or parsed.password or "@" in parsed.netloc)
        authority = ("[redacted]@" if had_userinfo else "") + host
        path = parsed.path or ""
        return "%s://%s%s" % (parsed.scheme, authority, path)
    return _scrub_text(raw, (), force_urls=True)


def _scrub_text(value, secrets=(), *, force_urls=True):
    text = str(value or "")
    for secret in sorted(
            {str(item) for item in secrets or ()
             if str(item) and len(str(item)) >= 4},
            key=len, reverse=True):
        text = text.replace(secret, "[redacted]")
    if force_urls:
        text = _URL_USERINFO_RE.sub(r"\1[redacted]@", text)
        text = _SENSITIVE_QUERY_RE.sub(r"\1[redacted]", text)
    text = _BEARER_RE.sub(r"\1[redacted]", text)
    text = _AUTHORIZATION_RE.sub(r"\1[redacted]", text)
    return text


def _scrub_report(value, secrets):
    """Recursively scrub known secrets and credential-shaped strings."""
    if isinstance(value, str):
        return _scrub_text(value, secrets)
    if isinstance(value, list):
        return [_scrub_report(item, secrets) for item in value]
    if isinstance(value, tuple):
        return [_scrub_report(item, secrets) for item in value]
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            # Report keys are fixed schema names.  Never replace substrings in
            # keys (a short fake key such as "test" would corrupt "latestAt").
            out[key] = _scrub_report(item, secrets)
        return out
    return value


def _browser_secret_values(value, out=None, depth=0):
    """Collect secret values embedded in a report for defense in depth."""
    if out is None:
        out = set()
    if depth > 12 or len(out) >= 64:
        return out
    if isinstance(value, dict):
        for key, item in value.items():
            key_text = str(key or "")
            if _BROWSER_SECRET_KEY_RE.search(key_text):
                if isinstance(item, str):
                    candidate = item.strip()
                    if 4 <= len(candidate) <= 1000:
                        out.add(candidate)
                elif isinstance(item, (list, tuple)):
                    for nested in item[:100]:
                        if isinstance(nested, str):
                            candidate = nested.strip()
                            if 4 <= len(candidate) <= 1000:
                                out.add(candidate)
            if isinstance(item, (dict, list, tuple)):
                _browser_secret_values(item, out, depth + 1)
    elif isinstance(value, (list, tuple)):
        for item in value[:1000]:
            if isinstance(item, (dict, list, tuple)):
                _browser_secret_values(item, out, depth + 1)
    return out


def _browser_url_summary(match):
    raw = match.group(0)
    trailing = ""
    while raw and raw[-1] in ".,;:!?)]}":
        trailing = raw[-1] + trailing
        raw = raw[:-1]
    safe = _url_host_summary(raw) if raw.lower().startswith(
        ("http://", "https://")) else ""
    return (safe or "[redacted-url]") + trailing


def _browser_long_token(match):
    token = match.group(0)
    body = token.rstrip("=")
    has_alpha = any(ch.isalpha() for ch in body)
    has_digit = any(ch.isdigit() for ch in body)
    if len(token) >= 32 or (len(token) >= 24 and has_alpha and has_digit):
        return "[redacted]"
    return token


def _browser_scrub_text(value, max_text, secrets=()):
    """Return bounded text with paths, URLs and credential shapes removed."""
    if not isinstance(value, str) or max_text <= 0:
        return ""
    work_limit = max(8192, max_text * 4 + 4096)
    text = value[:work_limit]
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    for secret in sorted(
            {item for item in secrets or ()
             if isinstance(item, str) and len(item) >= 4},
            key=len, reverse=True):
        text = text.replace(secret, "[redacted]")
    text = _BROWSER_QUOTED_PATH_RE.sub("[redacted]", text)
    text = _BROWSER_FILE_URL_RE.sub("[redacted]", text)
    text = _BROWSER_URL_RE.sub(_browser_url_summary, text)
    text = _BROWSER_WINDOWS_PATH_RE.sub("[redacted]", text)
    text = _BROWSER_UNC_PATH_RE.sub("[redacted]", text)
    text = _BROWSER_TILDE_PATH_RE.sub("[redacted]", text)
    text = _BROWSER_POSIX_PATH_RE.sub("[redacted]", text)
    text = _BROWSER_ABS_ROOT_RE.sub("[redacted]", text)
    text = _BROWSER_BARE_USERINFO_RE.sub("[redacted]", text)
    text = _BROWSER_SCP_REMOTE_RE.sub("[redacted]", text)
    text = _BROWSER_AUTHORIZATION_RE.sub("[redacted]", text)
    text = _BROWSER_AUTH_RE.sub("[redacted]", text)
    text = _BROWSER_JWT_RE.sub("[redacted]", text)
    text = _BROWSER_SECRET_ASSIGN_RE.sub("[redacted]", text)
    text = _BROWSER_TOKEN_SHAPE_RE.sub("[redacted]", text)
    text = _BROWSER_LONG_TOKEN_RE.sub(_browser_long_token, text)
    return text[:max_text]


def _browser_scalar_text(value, max_text, secrets):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return ""
    return _browser_scrub_text(str(value), max_text, secrets)


def _browser_id(value, secrets):
    return _browser_scalar_text(value, 120, secrets) or "unknown"


def _browser_check_status(value):
    if isinstance(value, str) and value in _BROWSER_CHECK_STATUSES:
        return value
    return "error"


def _browser_section_status(value, counts):
    if isinstance(value, str) and value in _BROWSER_STATUSES:
        return value
    if counts.get("error"):
        return "error"
    if counts.get("warn"):
        return "warn"
    return "ok"


def _browser_nonnegative_int(value):
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if value >= 0 else None


def _browser_count_map(value):
    if not isinstance(value, dict):
        return {}
    result = {}
    for key in _BROWSER_COUNT_KEYS:
        item = _browser_nonnegative_int(value.get(key))
        if item is not None:
            result[key] = item
    return result


def _browser_mode(value):
    if not isinstance(value, str):
        return ""
    if value == "unknown" or re.fullmatch(r"[0-7]{3,4}", value):
        return value
    return ""


def _browser_timestamp(value):
    if not isinstance(value, str):
        return ""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", value):
        return value
    return ""


def _browser_json_type_counts(value):
    if not isinstance(value, dict):
        return {}
    result = {}
    for key in _BROWSER_JSON_TYPE_KEYS:
        item = _browser_nonnegative_int(value.get(key))
        if item is not None:
            result[key] = item
    return result


def _browser_provider_rows(value, text_limit, secrets):
    if not isinstance(value, list):
        return None
    rows = []
    field_limit = min(text_limit, 120)
    for item in value[:100]:
        if not isinstance(item, dict):
            continue
        row = {}
        for key in ("id", "name"):
            text = _browser_scalar_text(
                item.get(key), field_limit, secrets)
            if text:
                row[key] = text
        if row:
            rows.append(row)
    return rows


def _browser_agent_rows(value, text_limit, secrets):
    if not isinstance(value, list):
        return None
    rows = []
    field_limit = min(text_limit, 120)
    for item in value[:100]:
        if not isinstance(item, dict):
            continue
        row = {}
        for key in ("id", "name", "version"):
            text = _browser_scalar_text(
                item.get(key), field_limit, secrets)
            if text:
                row[key] = text
        if isinstance(item.get("available"), bool):
            row["available"] = item["available"]
        if row:
            rows.append(row)
    return rows


def _browser_workspace_rows(value, text_limit, secrets):
    if not isinstance(value, list):
        return None
    rows = []
    field_limit = min(text_limit, 120)
    for item in value[:100]:
        if not isinstance(item, dict):
            continue
        row = {}
        for key in ("id", "name"):
            text = _browser_scalar_text(
                item.get(key), field_limit, secrets)
            if text:
                row[key] = text
        if (isinstance(item.get("status"), str) and
                item["status"] in _BROWSER_CHECK_STATUSES):
            row["status"] = item["status"]
        if (isinstance(item.get("projectMode"), str) and
                item["projectMode"] in ("git", "folder")):
            row["projectMode"] = item["projectMode"]
        for key in ("exists", "isDirectory", "referencedByActiveRun"):
            if isinstance(item.get(key), bool):
                row[key] = item[key]
        if row:
            rows.append(row)
    return rows


def _browser_details(value, text_limit, secrets):
    """Project details through an explicit allowlist; unknown keys are dropped."""
    if not isinstance(value, dict):
        return None
    out = {}
    counts = _browser_count_map(value.get("counts"))
    if counts:
        out["counts"] = counts
    for key in _BROWSER_DETAIL_INT_KEYS:
        item = _browser_nonnegative_int(value.get(key))
        if item is not None:
            out[key] = item
    for key in _BROWSER_DETAIL_MODE_KEYS:
        item = _browser_mode(value.get(key))
        if item:
            out[key] = item
    for key in ("ok", "available", "oversized"):
        if isinstance(value.get(key), bool):
            out[key] = value[key]
    quick_check = value.get("quickCheck")
    if (isinstance(quick_check, str) and
            quick_check in _BROWSER_QUICK_CHECK_VALUES):
        out["quickCheck"] = quick_check
    journal_mode = value.get("journalMode")
    if (isinstance(journal_mode, str) and
            journal_mode in _BROWSER_JOURNAL_MODES):
        out["journalMode"] = journal_mode
    top_level_types = _browser_json_type_counts(
        value.get("topLevelTypes"))
    if top_level_types:
        out["topLevelTypes"] = top_level_types
    latest_at = _browser_timestamp(value.get("latestAt"))
    if latest_at:
        out["latestAt"] = latest_at
    summary = _browser_scrub_text(
        value.get("summary"), min(text_limit, 200), secrets)
    if summary:
        out["summary"] = summary
    version = _browser_scalar_text(
        value.get("version"), min(text_limit, 80), secrets)
    if version:
        out["version"] = version
    agents = _browser_agent_rows(
        value.get("agents"), text_limit, secrets)
    if agents is not None:
        out["agents"] = agents
    providers = _browser_provider_rows(
        value.get("providers"), text_limit, secrets)
    if providers is not None:
        out["providers"] = providers
    workspaces = _browser_workspace_rows(
        value.get("workspaces"), text_limit, secrets)
    if workspaces is not None:
        out["workspaces"] = workspaces
    return out or None


def _browser_check(item, status, text_limit, secrets):
    result = {
        "id": _browser_id(item.get("id"), secrets),
        "status": status,
        "summary": _browser_scalar_text(
            item.get("summary"), text_limit, secrets),
    }
    details = _browser_details(
        item.get("details"), text_limit, secrets)
    if details:
        result["details"] = details
    return result


def _browser_section(section, section_key, max_checks, max_text, secrets):
    raw = section if isinstance(section, dict) else {}
    raw_checks = raw.get("checks")
    if not isinstance(raw_checks, list):
        raw_checks = []
    counts = {key: 0 for key in _SAFE_STATUS_ORDER}
    rows = []
    for item in raw_checks:
        if not isinstance(item, dict):
            continue
        status = _browser_check_status(item.get("status"))
        counts[status] += 1
        rows.append((item, status))
    counts["total"] = len(rows)
    summary = _browser_scalar_text(
        raw.get("summary"), max_text, secrets)
    if not summary:
        summary = _browser_scrub_text(
            _section_summary([
                {"status": status} for _item, status in rows
            ]),
            max_text, secrets)
    status = _browser_section_status(raw.get("status"), counts)
    checks = []
    truncated = len(rows) > max_checks
    if truncated and max_checks >= 2:
        content_limit = max_checks - 1
        for item, item_status in rows[:content_limit]:
            checks.append(_browser_check(
                item, item_status, max_text, secrets))
        omitted = len(rows) - content_limit
        notice = _browser_scrub_text(
            "检查项超过上限，已截断：另有 %d 项未返回" % omitted,
            max_text, secrets)
        checks.append({
            "id": section_key + ".checks.truncated",
            "status": "skip",
            "summary": notice,
        })
    else:
        for item, item_status in rows[:max_checks]:
            checks.append(_browser_check(
                item, item_status, max_text, secrets))
        if truncated:
            note = "检查项超过上限，已截断：另有 %d 项未返回" % (
                len(rows) - max_checks)
            summary = _browser_scrub_text(
                summary + ("；" if summary else "") + note,
                max_text, secrets)
    return {
        "status": status,
        "checks": checks,
        "counts": counts,
        "summary": summary,
    }


def browser_report(report, max_checks=60, max_text=500):
    """Return a strictly scrubbed, browser-safe projection of a full report.

    This is a pure function: it never reads or writes files and never mutates
    the input report.  Unknown detail fields are dropped by default.
    """
    try:
        check_limit = int(max_checks)
    except (TypeError, ValueError):
        check_limit = 60
    check_limit = max(0, min(check_limit, 1000))
    try:
        text_limit = int(max_text)
    except (TypeError, ValueError):
        text_limit = 500
    text_limit = max(0, min(text_limit, 10000))
    raw = report if isinstance(report, dict) else {}
    secrets = _browser_secret_values(raw)
    data = _browser_section(
        raw.get("data"), "data", check_limit, text_limit, secrets)
    sources = _browser_section(
        raw.get("sources"), "sources", check_limit, text_limit, secrets)
    overall_value = raw.get("overall")
    if (isinstance(overall_value, str) and
            overall_value in _BROWSER_STATUSES):
        overall = overall_value
    else:
        section_statuses = (data["status"], sources["status"])
        if "error" in section_statuses:
            overall = "error"
        elif "warn" in section_statuses:
            overall = "warn"
        else:
            overall = "ok"
    return {
        "generatedAt": _browser_scalar_text(
            raw.get("generatedAt"), min(text_limit, 64), secrets),
        "version": _browser_scalar_text(
            raw.get("version"), min(text_limit, 40), secrets),
        "overall": overall,
        "data": data,
        "sources": sources,
    }


def _check(check_id, status, summary, details=None):
    if status not in ("ok", "warn", "error", "skip"):
        raise ValueError("invalid check status: " + str(status))
    item = {
        "id": str(check_id),
        "status": status,
        "summary": _text(summary, 2000),
    }
    if details is not None:
        item["details"] = details
    return item


def _counts(checks):
    counts = {key: 0 for key in _SAFE_STATUS_ORDER}
    for check in checks:
        status = check.get("status")
        if status in counts:
            counts[status] += 1
    counts["total"] = len(checks)
    return counts


def _section_status(checks):
    worst = "ok"
    for check in checks:
        status = check.get("status") or "ok"
        if status == "error":
            return "error"
        if status == "warn":
            worst = "warn"
    return worst


def _section_summary(checks):
    counts = _counts(checks)
    return "共 %d 项：%d 通过，%d 告警，%d 错误，%d 跳过" % (
        counts["total"], counts["ok"], counts["warn"],
        counts["error"], counts["skip"])


def _finalize_report(report):
    for section_name in ("data", "sources"):
        section = report.setdefault(section_name, {})
        checks = section.get("checks")
        if not isinstance(checks, list):
            checks = []
            section["checks"] = checks
        section["counts"] = _counts(checks)
        section["status"] = _section_status(checks)
        section["summary"] = _section_summary(checks)
    statuses = (
        report.get("data", {}).get("status", "ok"),
        report.get("sources", {}).get("status", "ok"),
    )
    if "error" in statuses:
        report["overall"] = "error"
    elif "warn" in statuses:
        report["overall"] = "warn"
    else:
        report["overall"] = "ok"
    report.setdefault("generatedAt", _now_iso())
    report["version"] = REPORT_VERSION
    return report


def _limit_issues(issues):
    if len(issues) <= MAX_ISSUES:
        return list(issues)
    return list(issues[:MAX_ISSUES]) + [
        "另有 %d 项问题未列出" % (len(issues) - MAX_ISSUES)
    ]


def _status_for_issues(issues, warnings=None, *, default="ok"):
    if issues:
        return "error"
    if warnings:
        return "warn"
    return default


def _safe_mode(path):
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except OSError:
        return None


def _mode_text(mode):
    return ("%04o" % mode) if mode is not None else "unknown"


def _is_placeholder_secret(value):
    raw = str(value or "").strip()
    if not raw:
        return True
    lowered = raw.lower()
    if lowered in _PLACEHOLDER_VALUES:
        return True
    if (lowered.startswith((
            "your-", "your_", "replace-", "replace_", "placeholder",
            "changeme", "example-", "example_", "sk-xxx", "sk-your",
            "api_key_here", "api-key-here", "insert_"))
            or re.fullmatch(r"<[^>]+>", raw)
            or re.fullmatch(r"\$\{[^}]+\}", raw)
            or len(set(raw)) == 1):
        return True
    return False


def _is_valid_branch_name(value):
    branch = str(value or "").strip()
    if not branch:
        return True
    if (branch.startswith(("-", "/", ".")) or
            branch.endswith(("/", ".", ".lock")) or ".." in branch or
            "//" in branch or "@{" in branch or branch in ("HEAD", "@") or
            not _BRANCH_RE.fullmatch(branch) or
            any(part in ("", ".", "..") for part in branch.split("/"))):
        return False
    return True


def _is_positive_int(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _id_of(row):
    if not isinstance(row, dict):
        return ""
    value = row.get("id")
    return value.strip() if isinstance(value, str) else ""


def _index_entities(rows, label, issues, warnings):
    by_id = {}
    if not isinstance(rows, list):
        issues.append("%s 必须是数组" % label)
        return by_id
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            issues.append("%s[%d] 必须是对象" % (label, index))
            continue
        entity_id = _id_of(row)
        if not entity_id:
            issues.append("%s[%d] 缺少非空字符串 id" % (label, index))
            continue
        if entity_id in by_id:
            issues.append("%s 存在重复 ID：%s" % (label, entity_id))
        else:
            by_id[entity_id] = row
    return by_id


def _collect_timestamp_issues(value, path, issues, limit=200):
    if len(issues) >= limit:
        return
    if isinstance(value, dict):
        for key, item in value.items():
            current = "%s.%s" % (path, key) if path else str(key)
            if _TIMESTAMP_KEY_RE.search(str(key)) and item not in (None, ""):
                try:
                    _parse_timestamp(item)
                except ValueError:
                    issues.append("%s 不是可解析时间戳" % current)
                    if len(issues) >= limit:
                        return
            elif isinstance(item, (dict, list)):
                _collect_timestamp_issues(item, current, issues, limit)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _collect_timestamp_issues(
                item, "%s[%d]" % (path, index), issues, limit)


def _validate_orchestration(raw, code_data):
    """Validate orchestration.json against the production schema."""
    id_issues = []
    id_warnings = []
    ref_issues = []
    ref_warnings = []
    status_issues = []
    status_warnings = []
    timestamp_issues = []
    coordinator_issues = []
    coordinator_warnings = []
    counts = {
        "runs": 0,
        "tasks": 0,
        "dispatches": 0,
        "messages": 0,
        "queueMessages": 0,
        "queuedMessages": 0,
        "deliveringMessages": 0,
        "gates": 0,
        "handoffs": 0,
        "activeRuns": 0,
        "activeTasks": 0,
        "activeDispatches": 0,
        "openGates": 0,
    }
    if not isinstance(raw, dict):
        return {
            "id": _check("data.orchestration.ids", "error",
                         "orchestration.json 顶层必须是 JSON 对象"),
            "ref": _check("data.orchestration.references", "skip",
                          "因顶层结构错误跳过引用校验"),
            "status": _check("data.orchestration.statuses", "skip",
                             "因顶层结构错误跳过状态校验"),
            "timestamps": _check("data.orchestration.timestamps", "skip",
                                 "因顶层结构错误跳过时间戳校验"),
            "coordinator": _check("data.orchestration.coordinator", "skip",
                                  "因顶层结构错误跳过 coordinator 校验"),
            "activity": _check("data.orchestration.activity", "skip",
                               "因顶层结构错误跳过活跃统计"),
        }

    version = raw.get("version")
    if version is not None and (not _is_int(version) or version != 1):
        id_warnings.append(
            "version=%r（当前代码使用 version=1）" % (version,))
    next_value = raw.get("next")
    if next_value is not None and (not _is_int(next_value) or next_value < 1):
        status_issues.append("next 必须是 >=1 的整数")

    runs = raw.get("runs")
    tasks = raw.get("tasks")
    dispatches = raw.get("dispatches")
    messages = raw.get("messages")
    gates = raw.get("gates")
    handoffs = raw.get("handoffs", [])
    bindings = raw.get("coordinatorBindings", {})
    if runs is None:
        runs = []
    if tasks is None:
        tasks = []
    if dispatches is None:
        dispatches = []
    if messages is None:
        messages = []
    if gates is None:
        gates = []
    for label, rows in (
            ("runs", runs), ("tasks", tasks), ("dispatches", dispatches),
            ("messages", messages), ("gates", gates), ("handoffs", handoffs)):
        if not isinstance(rows, list):
            id_issues.append("%s 必须是数组" % label)
    if not isinstance(bindings, dict):
        id_issues.append("coordinatorBindings 必须是对象")
        bindings = {}

    run_map = _index_entities(runs, "runs", id_issues, id_warnings)
    task_map = _index_entities(tasks, "tasks", id_issues, id_warnings)
    dispatch_map = _index_entities(
        dispatches, "dispatches", id_issues, id_warnings)
    message_map = _index_entities(messages, "messages", id_issues, id_warnings)
    gate_map = _index_entities(gates, "gates", id_issues, id_warnings)
    handoff_map = _index_entities(
        handoffs, "handoffs", id_issues, id_warnings)
    counts.update({
        "runs": len(run_map),
        "tasks": len(task_map),
        "dispatches": len(dispatch_map),
        "messages": len(message_map),
        "gates": len(gate_map),
        "handoffs": len(handoff_map),
    })

    task_run = {
        task_id: str(row.get("runId") or "")
        for task_id, row in task_map.items()
    }
    dispatch_run = {
        dispatch_id: str(row.get("runId") or "")
        for dispatch_id, row in dispatch_map.items()
    }
    dispatch_task = {
        dispatch_id: str(row.get("taskId") or "")
        for dispatch_id, row in dispatch_map.items()
    }

    # Queue entries live on each run and share an ID namespace with messages.
    queue_map = {}
    queue_run = {}
    queue_task_map = {}
    for run_id, run in run_map.items():
        queue_rows = run.get("messageQueue", [])
        if not isinstance(queue_rows, list):
            id_issues.append("runs[%s].messageQueue 必须是数组" % run_id)
            continue
        counts["queueMessages"] += len(queue_rows)
        for index, row in enumerate(queue_rows):
            path = "runs[%s].messageQueue[%d]" % (run_id, index)
            if not isinstance(row, dict):
                id_issues.append(path + " 必须是对象")
                continue
            queue_id = _id_of(row)
            if not queue_id:
                id_issues.append(path + " 缺少非空字符串 id")
                continue
            if queue_id in queue_map or queue_id in message_map:
                id_issues.append("queue/message 存在重复 ID：%s" % queue_id)
            else:
                queue_map[queue_id] = row
            queue_run[queue_id] = run_id
            queue_task_map[queue_id] = str(row.get("taskId") or "")
            if row.get("runId") not in (None, "", run_id):
                ref_issues.append(
                    "queue[%s].runId 与所属 run 不一致" % queue_id)
            target = row.get("target")
            target_type = row.get("targetType")
            if target in (None, "", "coordinator"):
                if target_type not in (None, "", "coordinator"):
                    status_issues.append(
                        "queue[%s].targetType 应为 coordinator" % queue_id)
            else:
                target_dispatch = dispatch_map.get(str(target))
                if not target_dispatch:
                    ref_issues.append(
                        "queue[%s].target 指向不存在的 dispatch：%s" % (
                            queue_id, target))
                elif str(target_dispatch.get("runId") or "") != run_id:
                    ref_issues.append(
                        "queue[%s].target 指向其他 run 的 dispatch" % queue_id)
                if target_type not in (None, "", "worker"):
                    status_issues.append(
                        "queue[%s].targetType 应为 worker" % queue_id)
            mode = row.get("mode")
            if mode not in (None, "") and mode not in MESSAGE_MODES:
                status_issues.append(
                    "queue[%s].mode 非法：%r" % (queue_id, mode))
            status = row.get("status")
            if status not in (None, "") and status not in MESSAGE_STATUSES:
                status_issues.append(
                    "queue[%s].status 非法：%r" % (queue_id, status))
            if status == "queued":
                counts["queuedMessages"] += 1
            elif status == "delivering":
                counts["deliveringMessages"] += 1
            priority = row.get("priority")
            if priority not in (None, "") and priority not in MESSAGE_PRIORITIES:
                status_issues.append(
                    "queue[%s].priority 非法：%r" % (queue_id, priority))
            permission = row.get("permissionMode")
            if permission not in (None, "") and permission not in PERMISSION_MODES:
                status_issues.append(
                    "queue[%s].permissionMode 非法：%r" % (
                        queue_id, permission))
            for key in ("deliveryTaskId",):
                value = row.get(key)
                if value:
                    target_task = task_map.get(str(value))
                    if not target_task:
                        ref_issues.append(
                            "queue[%s].%s 指向不存在的 task：%s" % (
                                queue_id, key, value))
                    elif str(target_task.get("runId") or "") != run_id:
                        ref_issues.append(
                            "queue[%s].%s 指向其他 run 的 task" % (
                                queue_id, key))
            for key in ("deliveredToDispatchId", "deliveryDispatchId"):
                value = row.get(key)
                if value:
                    target_dispatch = dispatch_map.get(str(value))
                    if not target_dispatch:
                        ref_issues.append(
                            "queue[%s].%s 指向不存在的 dispatch：%s" % (
                                queue_id, key, value))
                    elif str(target_dispatch.get("runId") or "") != run_id:
                        ref_issues.append(
                            "queue[%s].%s 指向其他 run 的 dispatch" % (
                                queue_id, key))
            if status == "delivered" and not row.get("deliveredAt"):
                status_warnings.append(
                    "queue[%s] 已 delivered 但缺少 deliveredAt" % queue_id)
            if status == "failed" and not row.get("failedAt"):
                status_warnings.append(
                    "queue[%s] 已 failed 但缺少 failedAt" % queue_id)

    # Runs and coordinator bindings.
    for run_id, run in run_map.items():
        status = run.get("status")
        if status not in (None, "") and status not in RUN_STATUSES:
            status_issues.append(
                "run[%s].status 非法：%r" % (run_id, status))
        if status in ("ready", "running", "paused"):
            counts["activeRuns"] += 1
        workspace_id = _text(run.get("workspaceId"), 120)
        if workspace_id and code_data is not None:
            code_workspaces = code_data.get("workspaces", {})
            if workspace_id not in code_workspaces:
                ref_issues.append(
                    "run[%s].workspaceId 指向不存在的 workspace：%s" % (
                        run_id, workspace_id))
        for key in ("coordinatorStatus",):
            value = run.get(key)
            if value not in (None, "") and value not in COORDINATOR_STATUSES:
                coordinator_issues.append(
                    "run[%s].%s 非法：%r" % (run_id, key, value))
        _validate_coordinator_session(
            run_id, run, coordinator_issues, coordinator_warnings)
        events = run.get("coordinatorEvents", [])
        if events is not None and not isinstance(events, list):
            coordinator_issues.append(
                "run[%s].coordinatorEvents 必须是数组" % run_id)
        requests = run.get("coordinatorRequests")
        if requests is not None and not isinstance(requests, dict):
            coordinator_issues.append(
                "run[%s].coordinatorRequests 必须是对象" % run_id)
        queue_seq = run.get("messageQueueSeq")
        if queue_seq is not None and (
                not _is_int(queue_seq) or queue_seq < 0):
            status_issues.append(
                "run[%s].messageQueueSeq 必须是非负整数" % run_id)

    for handle, run_id in bindings.items():
        if not str(handle or "").strip():
            ref_issues.append("coordinatorBindings 存在空 handle")
        if not isinstance(run_id, str) or not run_id:
            ref_issues.append(
                "coordinatorBindings[%r] 必须是非空 runId" % (handle,))
        elif run_id not in run_map:
            ref_issues.append(
                "coordinatorBindings[%r] 指向不存在的 run：%s" % (
                    handle, run_id))
    for active_key in ("activeRun", "active_run"):
        active_value = raw.get(active_key)
        if active_value not in (None, ""):
            active_id = (
                active_value.get("id")
                if isinstance(active_value, dict) else active_value)
            if str(active_id) not in run_map:
                ref_issues.append(
                    "%s 指向不存在的 run：%s" % (active_key, active_id))

    # Tasks.
    for task_id, task in task_map.items():
        run_id = str(task.get("runId") or "")
        if not run_id:
            ref_issues.append("task[%s] 缺少 runId" % task_id)
        elif run_id not in run_map:
            ref_issues.append(
                "task[%s].runId 指向不存在的 run：%s" % (task_id, run_id))
        status = task.get("status")
        if status not in (None, "") and status not in TASK_STATUSES:
            status_issues.append(
                "task[%s].status 非法：%r" % (task_id, status))
        if status not in ("done", "failed", "blocked"):
            counts["activeTasks"] += 1
        deps = task.get("deps", [])
        if deps is None:
            deps = []
        if not isinstance(deps, list):
            status_issues.append("task[%s].deps 必须是数组" % task_id)
        else:
            for dep in deps:
                dep_id = str(dep or "")
                if dep_id == task_id:
                    ref_issues.append("task[%s] 依赖自身" % task_id)
                elif dep_id not in task_map:
                    ref_issues.append(
                        "task[%s].deps 指向不存在的 task：%s" % (
                            task_id, dep_id))
                elif str(task_map[dep_id].get("runId") or "") != run_id:
                    ref_issues.append(
                        "task[%s].deps 指向其他 run 的 task：%s" % (
                            task_id, dep_id))
        parent_id = _task_parent_id(task)
        if parent_id:
            parent = task_map.get(parent_id)
            if not parent:
                ref_issues.append(
                    "task[%s].parentTaskId 指向不存在的 task：%s" % (
                        task_id, parent_id))
            elif str(parent.get("runId") or "") != run_id:
                ref_issues.append(
                    "task[%s].parentTaskId 指向其他 run 的 task" % task_id)
        parent_dispatch_id = _text(task.get("parentDispatchId"), 80)
        if parent_dispatch_id:
            if parent_dispatch_id not in dispatch_map:
                ref_issues.append(
                    "task[%s].parentDispatchId 指向不存在的 dispatch：%s" % (
                        task_id, parent_dispatch_id))
            elif dispatch_run.get(parent_dispatch_id) != run_id:
                ref_issues.append(
                    "task[%s].parentDispatchId 指向其他 run 的 dispatch" %
                    task_id)
        winner = _text(task.get("winnerDispatchId"), 80)
        if winner:
            dispatch = dispatch_map.get(winner)
            if not dispatch:
                ref_issues.append(
                    "task[%s].winnerDispatchId 指向不存在的 dispatch：%s" % (
                        task_id, winner))
            elif dispatch.get("taskId") != task_id:
                ref_issues.append(
                    "task[%s].winnerDispatchId 未指向本 task 的 dispatch" %
                    task_id)
            elif dispatch.get("status") not in (None, "", "completed"):
                status_warnings.append(
                    "task[%s].winnerDispatchId 的 dispatch 状态不是 completed" %
                    task_id)
        dispatch_ids = task.get("dispatchIds", [])
        if dispatch_ids is None:
            dispatch_ids = []
        if not isinstance(dispatch_ids, list):
            status_issues.append("task[%s].dispatchIds 必须是数组" % task_id)
        else:
            for dispatch_id in dispatch_ids:
                dispatch_id = str(dispatch_id or "")
                dispatch = dispatch_map.get(dispatch_id)
                if not dispatch:
                    ref_issues.append(
                        "task[%s].dispatchIds 指向不存在的 dispatch：%s" % (
                            task_id, dispatch_id))
                elif dispatch.get("taskId") != task_id:
                    ref_issues.append(
                        "task[%s].dispatchIds 包含其他 task 的 dispatch：%s" % (
                            task_id, dispatch_id))
        for key in ("followupOfTaskId",):
            value = _text(task.get(key), 80)
            if value and value not in task_map:
                ref_issues.append(
                    "task[%s].%s 指向不存在的 task：%s" % (
                        task_id, key, value))
        for key in ("continuationOfDispatchId",):
            value = _text(task.get(key), 80)
            if value and value not in dispatch_map:
                ref_issues.append(
                    "task[%s].%s 指向不存在的 dispatch：%s" % (
                        task_id, key, value))
        for key in ("sourceMessageId",):
            value = _text(task.get(key), 80)
            if value and value not in message_map and value not in queue_map:
                ref_issues.append(
                    "task[%s].%s 指向不存在的消息：%s" % (
                        task_id, key, value))
        for key in ("handoffId",):
            value = _text(task.get(key), 80)
            if value and value not in handoff_map:
                ref_issues.append(
                    "task[%s].%s 指向不存在的 handoff：%s" % (
                        task_id, key, value))

    # Dispatch references and statuses.
    for dispatch_id, dispatch in dispatch_map.items():
        run_id = str(dispatch.get("runId") or "")
        task_id = str(dispatch.get("taskId") or "")
        if not run_id:
            ref_issues.append("dispatch[%s] 缺少 runId" % dispatch_id)
        elif run_id not in run_map:
            ref_issues.append(
                "dispatch[%s].runId 指向不存在的 run：%s" % (
                    dispatch_id, run_id))
        if not task_id:
            ref_issues.append("dispatch[%s] 缺少 taskId" % dispatch_id)
        elif task_id not in task_map:
            ref_issues.append(
                "dispatch[%s].taskId 指向不存在的 task：%s" % (
                    dispatch_id, task_id))
        elif str(task_map[task_id].get("runId") or "") != run_id:
            ref_issues.append(
                "dispatch[%s].taskId 与 run 不一致" % dispatch_id)
        status = dispatch.get("status")
        if status not in (None, "") and status not in DISPATCH_STATUSES:
            status_issues.append(
                "dispatch[%s].status 非法：%r" % (dispatch_id, status))
        if status in DISPATCH_ACTIVE:
            counts["activeDispatches"] += 1
        for key in (
                "parentDispatchId", "retryOf", "continuedFromDispatchId",
                "reuseFromDispatchId", "stoppedByDispatchId"):
            value = _text(dispatch.get(key), 80)
            if not value:
                continue
            ref_dispatch = dispatch_map.get(value)
            if not ref_dispatch:
                ref_issues.append(
                    "dispatch[%s].%s 指向不存在的 dispatch：%s" % (
                        dispatch_id, key, value))
            elif str(ref_dispatch.get("runId") or "") != run_id:
                ref_issues.append(
                    "dispatch[%s].%s 指向其他 run 的 dispatch" % (
                        dispatch_id, key))
        for key in ("handoffId",):
            value = _text(dispatch.get(key), 80)
            if value and value not in handoff_map:
                ref_issues.append(
                    "dispatch[%s].%s 指向不存在的 handoff：%s" % (
                        dispatch_id, key, value))
        delivery_message_id = _text(dispatch.get("deliveryMessageId"), 80)
        if (delivery_message_id and
                delivery_message_id not in message_map and
                delivery_message_id not in queue_map):
            ref_issues.append(
                "dispatch[%s].deliveryMessageId 指向不存在的消息：%s" % (
                    dispatch_id, delivery_message_id))
        code_run_id = _text(dispatch.get("codeRunId"), 120)
        if code_run_id and code_data is not None:
            code_runs = code_data.get("runs", {})
            code_run = code_runs.get(code_run_id) if isinstance(
                code_runs, dict) else None
            if not code_run:
                ref_issues.append(
                    "dispatch[%s].codeRunId 指向不存在的 code run：%s" % (
                        dispatch_id, code_run_id))
            elif (code_run.get("workspaceId") and run_id in run_map and
                  run_map[run_id].get("workspaceId") and
                  str(code_run.get("workspaceId")) !=
                  str(run_map[run_id].get("workspaceId"))):
                ref_warnings.append(
                    "dispatch[%s] 与 code run 的 workspaceId 不一致" %
                    dispatch_id)
        branch = dispatch.get("branch")
        if isinstance(branch, str) and branch and not _is_valid_branch_name(branch):
            status_issues.append(
                "dispatch[%s].branch 非法：%r" % (dispatch_id, branch))

    # Messages and their threads.
    message_threads = {}
    for message_id, message in message_map.items():
        message_threads[message_id] = _thread_identity(message)
    for queue_id, message in queue_map.items():
        message_threads[queue_id] = _thread_identity(message)
    for message_id, message in message_map.items():
        run_id = str(message.get("runId") or "")
        if not run_id:
            ref_issues.append("message[%s] 缺少 runId" % message_id)
        elif run_id not in run_map:
            ref_issues.append(
                "message[%s].runId 指向不存在的 run：%s" % (
                    message_id, run_id))
        task_id = _text(message.get("taskId"), 80)
        if task_id:
            task = task_map.get(task_id)
            if not task:
                ref_issues.append(
                    "message[%s].taskId 指向不存在的 task：%s" % (
                        message_id, task_id))
            elif run_id and str(task.get("runId") or "") != run_id:
                ref_issues.append(
                    "message[%s].taskId 指向其他 run 的 task" % message_id)
        dispatch_id = _text(message.get("dispatchId"), 80)
        if dispatch_id:
            dispatch = dispatch_map.get(dispatch_id)
            if not dispatch:
                ref_issues.append(
                    "message[%s].dispatchId 指向不存在的 dispatch：%s" % (
                        message_id, dispatch_id))
            elif run_id and str(dispatch.get("runId") or "") != run_id:
                ref_issues.append(
                    "message[%s].dispatchId 指向其他 run 的 dispatch" %
                    message_id)
        _validate_message_links(
            message_id, message, run_id, message_map, queue_map,
            queue_run, message_threads, ref_issues, ref_warnings)

    for queue_id, message in queue_map.items():
        run_id = queue_run.get(queue_id, "")
        _validate_message_links(
            queue_id, message, run_id, message_map, queue_map,
            queue_run, message_threads, ref_issues, ref_warnings)

    # Gates and task.gateOpen consistency.
    open_gate_tasks = set()
    for gate_id, gate in gate_map.items():
        run_id = str(gate.get("runId") or "")
        task_id = str(gate.get("taskId") or "")
        if not run_id:
            ref_issues.append("gate[%s] 缺少 runId" % gate_id)
        elif run_id not in run_map:
            ref_issues.append(
                "gate[%s].runId 指向不存在的 run：%s" % (gate_id, run_id))
        if not task_id:
            ref_issues.append("gate[%s] 缺少 taskId" % gate_id)
        elif task_id not in task_map:
            ref_issues.append(
                "gate[%s].taskId 指向不存在的 task：%s" % (gate_id, task_id))
        elif run_id and str(task_map[task_id].get("runId") or "") != run_id:
            ref_issues.append(
                "gate[%s].taskId 与 run 不一致" % gate_id)
        dispatch_id = _text(gate.get("dispatchId"), 80)
        if dispatch_id:
            dispatch = dispatch_map.get(dispatch_id)
            if not dispatch:
                ref_issues.append(
                    "gate[%s].dispatchId 指向不存在的 dispatch：%s" % (
                        gate_id, dispatch_id))
            elif run_id and str(dispatch.get("runId") or "") != run_id:
                ref_issues.append(
                    "gate[%s].dispatchId 指向其他 run 的 dispatch" % gate_id)
        parent_dispatch_id = _text(gate.get("parentDispatchId"), 80)
        if parent_dispatch_id:
            parent_dispatch = dispatch_map.get(parent_dispatch_id)
            if not parent_dispatch:
                ref_issues.append(
                    "gate[%s].parentDispatchId 指向不存在的 dispatch：%s" % (
                        gate_id, parent_dispatch_id))
            elif run_id and str(parent_dispatch.get("runId") or "") != run_id:
                ref_issues.append(
                    "gate[%s].parentDispatchId 指向其他 run 的 dispatch" %
                    gate_id)
        kind = gate.get("kind")
        if kind not in (None, "") and kind not in GATE_KINDS:
            status_issues.append(
                "gate[%s].kind 非法：%r" % (gate_id, kind))
        status = gate.get("status")
        if status not in GATE_STATUSES:
            status_issues.append(
                "gate[%s].status 非法：%r" % (gate_id, status))
        if status == "open":
            counts["openGates"] += 1
            if task_id:
                open_gate_tasks.add((run_id, task_id))
            for key in ("resolution", "resolvedAt", "resolvedBy"):
                if gate.get(key) not in (None, ""):
                    status_issues.append(
                        "gate[%s] 状态 open 但 %s 非空" % (gate_id, key))
        elif status == "resolved":
            if not _text(gate.get("resolution"), 4000):
                status_issues.append(
                    "gate[%s] 状态 resolved 但缺少 resolution" % gate_id)
            if not gate.get("resolvedAt"):
                status_issues.append(
                    "gate[%s] 状态 resolved 但缺少 resolvedAt" % gate_id)
            if not _text(gate.get("resolvedBy"), 80):
                status_issues.append(
                    "gate[%s] 状态 resolved 但缺少 resolvedBy" % gate_id)
    for task_id, task in task_map.items():
        if not isinstance(task.get("gateOpen"), bool):
            continue
        run_id = str(task.get("runId") or "")
        expected = (run_id, task_id) in open_gate_tasks
        if task.get("gateOpen") != expected:
            status_issues.append(
                "task[%s].gateOpen=%s 与 open gate 不一致" % (
                    task_id, task.get("gateOpen")))

    # Handoff references.
    for handoff_id, row in handoff_map.items():
        run_id = str(row.get("runId") or "")
        if not run_id:
            ref_issues.append("handoff[%s] 缺少 runId" % handoff_id)
        elif run_id not in run_map:
            ref_issues.append(
                "handoff[%s].runId 指向不存在的 run：%s" % (
                    handoff_id, run_id))
        for key, target_map in (
                ("taskId", task_map),
                ("sourceDispatchId", dispatch_map)):
            value = _text(row.get(key), 80)
            if not value:
                continue
            # Coordinator-thread handoffs are synthesized by bridge.py with
            # this sentinel task id; they intentionally have no task row.
            if key == "taskId" and value == "coordinator-thread":
                continue
            if value not in target_map:
                ref_issues.append(
                    "handoff[%s].%s 指向不存在对象：%s" % (
                        handoff_id, key, value))
            elif (run_id and
                  str(target_map[value].get("runId") or "") != run_id):
                ref_issues.append(
                    "handoff[%s].%s 与 run 不一致" % (handoff_id, key))
        source = row.get("source")
        if isinstance(source, dict):
            code_run_id = _text(source.get("codeRunId"), 120)
            if code_run_id and code_data is not None:
                code_runs = code_data.get("runs", {})
                if code_run_id not in code_runs:
                    ref_issues.append(
                        "handoff[%s].source.codeRunId 不存在：%s" % (
                            handoff_id, code_run_id))

    _collect_timestamp_issues(raw, "", timestamp_issues)
    return {
        "id": _check(
            "data.orchestration.ids",
            _status_for_issues(id_issues, id_warnings),
            ("ID 唯一且结构合法" if not id_issues and not id_warnings else
             ("%d 个 ID/顶层结构问题（示例：%s）" % (
                 len(id_issues), id_issues[0]) if id_issues else
              "顶层结构合法，含 %d 个提示" % len(id_warnings))),
            ({"issues": _limit_issues(id_issues),
              "warnings": _limit_issues(id_warnings)}
             if id_issues or id_warnings else None),
        ),
        "ref": _check(
            "data.orchestration.references",
            _status_for_issues(ref_issues, ref_warnings),
            "引用完整" if not ref_issues and not ref_warnings else
            "发现 %d 个断引用%s" % (
                len(ref_issues),
                "、%d 个提示" % len(ref_warnings)
                if ref_warnings else ""),
            ({"issues": _limit_issues(ref_issues),
              "warnings": _limit_issues(ref_warnings)}
             if ref_issues or ref_warnings else None),
        ),
        "status": _check(
            "data.orchestration.statuses",
            _status_for_issues(status_issues, status_warnings),
            "状态与关联字段合法"
            if not status_issues and not status_warnings else
            "发现 %d 个状态/一致性问题" % len(status_issues),
            ({"issues": _limit_issues(status_issues),
              "warnings": _limit_issues(status_warnings)}
             if status_issues or status_warnings else None),
        ),
        "timestamps": _check(
            "data.orchestration.timestamps",
            _status_for_issues(timestamp_issues),
            "时间戳可解析" if not timestamp_issues else
            "%d 个时间戳字段无法解析" % len(timestamp_issues),
            {"issues": _limit_issues(timestamp_issues)}
            if timestamp_issues else None,
        ),
        "coordinator": _check(
            "data.orchestration.coordinator",
            _status_for_issues(
                coordinator_issues, coordinator_warnings),
            ("coordinator session 字段形状合法"
             if not coordinator_issues and not coordinator_warnings else
             "%d 个 coordinator session 字段问题%s" % (
                 len(coordinator_issues),
                 "、%d 个提示" % len(coordinator_warnings)
                 if coordinator_warnings else "")),
            ({"issues": _limit_issues(coordinator_issues),
              "warnings": _limit_issues(coordinator_warnings)}
             if coordinator_issues or coordinator_warnings else None),
        ),
        "activity": _check(
            "data.orchestration.activity",
            "ok",
            "活跃 runs %d，tasks %d，dispatches %d，queue %d，open gates %d" % (
                counts["activeRuns"], counts["activeTasks"],
                counts["activeDispatches"],
                counts["queuedMessages"] + counts["deliveringMessages"],
                counts["openGates"]),
            {"counts": counts,
             "summary": "只读计数：活跃 run/task/dispatch、待处理队列与 open gate"},
        ),
    }


def _task_parent_id(task):
    for key in ("parentTaskId", "parentId", "parent"):
        raw = task.get(key)
        if isinstance(raw, dict):
            raw = raw.get("id") or raw.get("taskId") or ""
        value = _text(raw, 80)
        if value:
            return value
    return ""


def _thread_identity(row):
    if not isinstance(row, dict):
        return ""
    return _text(
        row.get("threadId") or row.get("thread_id") or row.get("id"), 80)


def _validate_message_links(
        message_id, message, run_id, message_map, queue_map, queue_runs,
        message_threads, ref_issues, warnings):
    parent_id = _text(message.get("parentMessageId"), 80)
    if parent_id:
        if parent_id == message_id:
            ref_issues.append(
                "message[%s].parentMessageId 指向自身" % message_id)
        elif parent_id not in message_map and parent_id not in queue_map:
            ref_issues.append(
                "message[%s].parentMessageId 指向不存在的消息：%s" % (
                    message_id, parent_id))
        else:
            parent = message_map.get(parent_id) or queue_map.get(parent_id) or {}
            parent_run = str(
                parent.get("runId") or queue_runs.get(parent_id) or "")
            if run_id and parent_run and parent_run != run_id:
                ref_issues.append(
                    "message[%s].parentMessageId 指向其他 run 的消息" %
                    message_id)
            thread_id = _text(message.get("threadId"), 80)
            parent_thread = message_threads.get(parent_id, "")
            if thread_id and parent_thread and thread_id != parent_thread:
                ref_issues.append(
                    "message[%s].threadId 与父消息线程不一致" % message_id)
    thread_id = _text(message.get("threadId"), 80)
    if thread_id:
        known_threads = set(message_threads.values())
        if (thread_id != message_id and
                thread_id not in known_threads and
                thread_id not in message_map and
                thread_id not in queue_map):
            warnings.append(
                "message[%s].threadId 未指向现有消息线程：%s" % (
                    message_id, thread_id))


def _validate_coordinator_session(run_id, run, issues, warnings):
    started = _parse_timestamp_safe(run.get("coordinatorSessionStartedAt"))
    ended = _parse_timestamp_safe(run.get("coordinatorSessionEndedAt"))
    session_id = run.get("coordinatorSessionId")
    active = run.get("coordinatorSessionActive")
    if session_id not in (None, ""):
        if (not isinstance(session_id, str) or
                not _SESSION_ID_RE.fullmatch(session_id)):
            issues.append(
                "run[%s].coordinatorSessionId 格式非法" % run_id)
    if run.get("coordinatorSessionExitCode") is not None and not _is_int(
            run.get("coordinatorSessionExitCode")):
        issues.append(
            "run[%s].coordinatorSessionExitCode 必须为整数或 null" % run_id)
    for key in (
            "coordinatorSessionTimedOut", "coordinatorSessionActive",
            "coordinatorAgentSessionResumed"):
        if key in run and not isinstance(run.get(key), bool):
            issues.append("run[%s].%s 必须是布尔值" % (run_id, key))
    cursor = run.get("coordinatorSessionLogCursor")
    if cursor is not None and (not _is_int(cursor) or cursor < 0):
        issues.append(
            "run[%s].coordinatorSessionLogCursor 必须是非负整数" % run_id)
    turns = run.get("coordinatorTurns")
    if turns is not None and (not _is_int(turns) or turns < 0):
        issues.append(
            "run[%s].coordinatorTurns 必须是非负整数" % run_id)
    status = run.get("coordinatorSessionStatus")
    if status is not None and str(status) not in COORDINATOR_SESSION_STATUSES:
        warnings.append(
            "run[%s].coordinatorSessionStatus 非预期值：%r" % (run_id, status))
    agent_session_id = run.get("coordinatorAgentSessionId")
    if agent_session_id not in (None, ""):
        if (not isinstance(agent_session_id, str) or
                not _AGENT_SESSION_ID_RE.fullmatch(agent_session_id)):
            issues.append(
                "run[%s].coordinatorAgentSessionId 格式非法" % run_id)
    kind = run.get("coordinatorAgentSessionKind")
    if kind not in (None, ""):
        if (not isinstance(kind, str) or
                not re.fullmatch(r"[a-z0-9_-]{1,20}", kind)):
            issues.append(
                "run[%s].coordinatorAgentSessionKind 格式非法" % run_id)
    if active is True and ended:
        warnings.append(
            "run[%s] coordinatorSessionActive=true 但已有 endedAt" % run_id)
    if started and ended and ended < started:
        issues.append(
            "run[%s] coordinatorSessionEndedAt 早于 startedAt" % run_id)
    if active is True and not _text(run.get("coordinatorSessionStartedAt"), 80):
        warnings.append(
            "run[%s] coordinatorSessionActive=true 但缺少 startedAt" % run_id)


def _parse_worktree_porcelain(text):
    entries = []
    current = {}
    for line in (text or "").splitlines() + [""]:
        if not line.strip():
            if current.get("path"):
                entries.append(current)
            current = {}
            continue
        if line.startswith("worktree "):
            current["path"] = line[len("worktree "):].strip()
        elif line.startswith("branch "):
            ref = line[len("branch "):].strip()
            current["branchRef"] = ref
            current["branch"] = (
                ref[len("refs/heads/"):]
                if ref.startswith("refs/heads/") else ref)
        elif line.strip() == "detached":
            current["detached"] = True
        elif line.strip() == "bare":
            current["bare"] = True
    return entries


def _validate_code_structure(raw, state_dir):
    issues = []
    warnings = []
    counts = {
        "workspaces": 0,
        "runs": 0,
        "activeRuns": 0,
        "setupRuns": 0,
    }
    if not isinstance(raw, dict):
        return {
            "structure": _check(
                "data.code-workspaces.integrity", "error",
                "code-workspaces.json 顶层必须是 JSON 对象"),
            "processes": _check(
                "data.code-workspaces.processes", "skip",
                "因顶层结构错误跳过 PID 校验"),
            "worktrees": _check(
                "data.code-workspaces.worktrees", "skip",
                "因顶层结构错误跳过 worktree 校验"),
            "parsed": None,
        }
    version = raw.get("version")
    if version is not None and (not _is_int(version) or version != 1):
        warnings.append("version=%r（当前代码使用 version=1）" % (version,))
    workspaces = raw.get("workspaces", [])
    runs = raw.get("runs", [])
    setup_runs = raw.get("setupRuns", {})
    if not isinstance(workspaces, list):
        issues.append("workspaces 必须是数组")
        workspaces = []
    if not isinstance(runs, list):
        issues.append("runs 必须是数组")
        runs = []
    if not isinstance(setup_runs, dict):
        issues.append("setupRuns 必须是对象")
        setup_runs = {}
    workspace_map = _index_entities(
        workspaces, "workspaces", issues, warnings)
    run_map = _index_entities(runs, "runs", issues, warnings)
    counts["workspaces"] = len(workspace_map)
    counts["runs"] = len(run_map)
    counts["setupRuns"] = len(setup_runs)

    workspace_path_modes = {}
    for workspace_id, workspace in workspace_map.items():
        path_value = workspace.get("path")
        if not isinstance(path_value, str) or not path_value.strip():
            issues.append("workspace[%s].path 必须是非空字符串" % workspace_id)
        else:
            raw_path = Path(path_value).expanduser()
            if not raw_path.is_absolute():
                issues.append(
                    "workspace[%s].path 必须是绝对路径" % workspace_id)
            mode = workspace.get("projectMode")
            if mode not in (None, "") and mode not in PROJECT_MODES:
                issues.append(
                    "workspace[%s].projectMode 非法：%r" % (
                        workspace_id, mode))
            key = (os.path.normpath(str(raw_path)), mode or "git")
            if key in workspace_path_modes:
                warnings.append(
                    "workspace[%s] 与 %s 指向同一路径和模式" % (
                        workspace_id, workspace_path_modes[key]))
            else:
                workspace_path_modes[key] = workspace_id
        base = workspace.get("base")
        if base not in (None, ""):
            if (not isinstance(base, str) or
                    not re.fullmatch(
                        r"[A-Za-z0-9][A-Za-z0-9._/@{}~^:+-]*", base)):
                issues.append(
                    "workspace[%s].base 不是合法 Git ref" % workspace_id)
        remote = workspace.get("remote")
        if remote not in (None, ""):
            if (not isinstance(remote, str) or
                    not re.fullmatch(r"[A-Za-z0-9._-]+", remote)):
                issues.append(
                    "workspace[%s].remote 名称非法" % workspace_id)

    active_paths = {}
    active_branches = {}
    worktree_runs = []
    for run_id, run in run_map.items():
        workspace_id = str(run.get("workspaceId") or "")
        workspace = workspace_map.get(workspace_id)
        if not workspace_id:
            issues.append("code run[%s] 缺少 workspaceId" % run_id)
        elif not workspace:
            issues.append(
                "code run[%s].workspaceId 指向不存在的 workspace：%s" % (
                    run_id, workspace_id))
        project_mode = run.get("projectMode")
        if project_mode not in (None, "") and project_mode not in PROJECT_MODES:
            issues.append(
                "code run[%s].projectMode 非法：%r" % (
                    run_id, project_mode))
        status = run.get("status")
        if status not in (None, "") and status not in CODE_RUN_STATUSES:
            issues.append(
                "code run[%s].status 非法：%r" % (run_id, status))
        if status in CODE_ACTIVE_STATUSES:
            counts["activeRuns"] += 1
        worktree_mode = run.get("worktreeMode")
        if (worktree_mode not in (None, "") and
                worktree_mode not in WORKTREE_MODES):
            issues.append(
                "code run[%s].worktreeMode 非法：%r" % (
                    run_id, worktree_mode))
        worktree_state = run.get("worktreeState")
        if (worktree_state not in (None, "") and
                worktree_state not in WORKTREE_STATES):
            warnings.append(
                "code run[%s].worktreeState 非预期值：%r" % (
                    run_id, worktree_state))
        branch = run.get("branch")
        if branch not in (None, "") and not _is_valid_branch_name(branch):
            issues.append(
                "code run[%s].branch 非法：%r" % (run_id, branch))
        base_branch = run.get("baseBranch")
        if (base_branch not in (None, "") and
                not _is_valid_branch_name(base_branch)):
            issues.append(
                "code run[%s].baseBranch 非法：%r" % (
                    run_id, base_branch))
        if (project_mode != "folder" and
                not (run.get("worktreeReused") or worktree_mode == "reuse") and
                not branch):
            warnings.append("code run[%s] 缺少 branch" % run_id)
        parent_run_id = _text(run.get("parentRunId"), 80)
        if parent_run_id and parent_run_id not in run_map:
            issues.append(
                "code run[%s].parentRunId 指向不存在的 run：%s" % (
                    run_id, parent_run_id))

        raw_worktree = run.get("worktree")
        worktree_path = None
        if raw_worktree in (None, ""):
            if status in CODE_ACTIVE_STATUSES:
                issues.append("活跃 code run[%s] 缺少 worktree 路径" % run_id)
            else:
                warnings.append("code run[%s] 缺少 worktree 路径" % run_id)
        elif not isinstance(raw_worktree, str):
            issues.append("code run[%s].worktree 必须是字符串" % run_id)
        else:
            worktree_path = Path(raw_worktree).expanduser()
            if not worktree_path.is_absolute():
                issues.append(
                    "code run[%s].worktree 必须是绝对路径" % run_id)
            else:
                normalized = os.path.normpath(str(worktree_path))
                if project_mode == "folder":
                    if workspace and workspace.get("path"):
                        ws_norm = os.path.normpath(
                            str(Path(workspace["path"]).expanduser()))
                        if normalized != ws_norm:
                            warnings.append(
                                "folder code run[%s].worktree 与 workspace 路径不一致" %
                                run_id)
                elif not (run.get("worktreeReused") or worktree_mode == "reuse"):
                    default_root = os.path.normpath(
                        str(state_dir / "code" / "worktrees"))
                    child_marker = (
                        os.sep + os.path.join(".agent-office", "children") + os.sep)
                    if not (normalized.startswith(default_root + os.sep) or
                            child_marker in normalized):
                        warnings.append(
                            "code run[%s].worktree 不在 AO 默认 worktree 目录" %
                            run_id)
                if workspace and workspace.get("path") and project_mode != "folder":
                    ws_norm = os.path.normpath(
                        str(Path(workspace["path"]).expanduser()))
                    if normalized == ws_norm:
                        issues.append(
                            "code run[%s] 将主工作树当作 Git worktree" % run_id)
            worktree_runs.append((run_id, run, worktree_path, workspace))
        if status in CODE_ACTIVE_STATUSES:
            if worktree_path is not None:
                normalized = os.path.normpath(str(worktree_path))
                if normalized in active_paths:
                    warnings.append(
                        "活跃 code runs %s 与 %s 共用同一 worktree" % (
                            active_paths[normalized], run_id))
                else:
                    active_paths[normalized] = run_id
            if branch:
                if branch in active_branches:
                    warnings.append(
                        "活跃 code runs %s 与 %s 占用同一分支 %s" % (
                            active_branches[branch], run_id, branch))
                else:
                    active_branches[branch] = run_id

    for setup_key, marker in setup_runs.items():
        if not isinstance(marker, dict):
            issues.append("setupRuns[%s] 必须是对象" % setup_key)
            continue
        run_id = _text(marker.get("runId"), 80)
        workspace_id = _text(marker.get("workspaceId"), 80)
        if run_id and run_id not in run_map:
            issues.append(
                "setupRuns[%s].runId 指向不存在的 run：%s" % (
                    setup_key, run_id))
        if workspace_id and workspace_id not in workspace_map:
            issues.append(
                "setupRuns[%s].workspaceId 指向不存在的 workspace：%s" % (
                    setup_key, workspace_id))
        status = marker.get("status")
        if status not in (None, "") and status not in (
                "running", "succeeded", "failed"):
            warnings.append(
                "setupRuns[%s].status 非预期值：%r" % (setup_key, status))
        owner_pid = marker.get("ownerPid")
        if status == "running" and not _is_positive_int(owner_pid):
            warnings.append(
                "setupRuns[%s] running 但 ownerPid 无效" % setup_key)

    _collect_timestamp_issues(raw, "", issues)
    parsed = {
        "raw": raw,
        "workspaces": workspace_map,
        "runs": run_map,
        "setupRuns": setup_runs,
        "worktreeRuns": worktree_runs,
    }
    return {
        "structure": _check(
            "data.code-workspaces.integrity",
            _status_for_issues(issues, warnings),
            "workspace/run/setupRun ID、引用与状态合法"
            if not issues and not warnings else
            "发现 %d 个结构/引用问题%s" % (
                len(issues),
                "、%d 个提示" % len(warnings) if warnings else ""),
            ({"issues": _limit_issues(issues),
              "warnings": _limit_issues(warnings),
              "counts": counts}
             if issues or warnings else {"counts": counts}),
        ),
        "parsed": parsed,
    }


def _pid_liveness_readonly(pid, expected_start="", expected_pgid=0):
    """Reuse code_workspace.pid_liveness when available; never signal-kill."""
    try:
        import code_workspace
        checker = getattr(code_workspace, "pid_liveness", None)
        if callable(checker):
            return checker(pid, expected_start, expected_pgid)
    except Exception:
        pass
    result = {
        "pid": pid,
        "pgid": expected_pgid,
        "pidAlive": False,
        "alive": False,
        "verified": False,
        "identityMatches": None,
        "currentPgid": 0,
        "expectedStart": str(expected_start or ""),
        "observedStart": "",
        "state": "unverifiable",
        "proof": "pid_check_unavailable",
    }
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        result.update({"state": "exited", "proof": "pid_gone", "verified": True})
        return result
    except PermissionError:
        result.update({"pidAlive": True, "proof": "pid_unreadable"})
        return result
    except OSError:
        result.update({"pidAlive": True, "proof": "pid_unknown"})
        return result
    result.update({"pidAlive": True, "alive": True, "proof": "pid_alive"})
    return result


def _validate_code_processes(parsed):
    if not parsed:
        return _check("data.code-workspaces.processes", "skip",
                      "无可校验的 code-workspace 状态")
    issues = []
    observations = []
    unstarted = 0
    active = [
        (run_id, run) for run_id, run in parsed["runs"].items()
        if run.get("status") in CODE_PROCESS_STATUSES
    ]
    for run_id, run in active:
        pid = run.get("pid")
        if not _is_positive_int(pid):
            if run.get("status") in ("starting", "queued"):
                observations.append({
                    "runId": run_id, "pid": pid, "state": "not_started",
                    "proof": "no_pid_yet",
                })
                unstarted += 1
                continue
            issues.append("活跃 code run[%s] 没有有效 PID" % run_id)
            observations.append({
                "runId": run_id, "pid": pid, "state": "missing",
                "proof": "no_pid",
            })
            continue
        expected_pgid = run.get("pidPgid")
        if not _is_int(expected_pgid) or expected_pgid <= 0:
            expected_pgid = 0
        info = _pid_liveness_readonly(
            pid, str(run.get("pidStart") or ""), expected_pgid)
        observation = {
            "runId": run_id,
            "pid": pid,
            "state": info.get("state") or "unverifiable",
            "proof": info.get("proof") or "",
            "pidAlive": bool(info.get("pidAlive")),
            "identityMatches": info.get("identityMatches"),
        }
        observations.append(observation)
        state = observation["state"]
        if state == "live" and info.get("verified"):
            continue
        if state == "exited" and observation.get("identityMatches") is False:
            issues.append(
                "活跃 code run[%s] 的 PID 已复用（原进程已退出）" % run_id)
        elif state == "exited":
            issues.append(
                "活跃 code run[%s] 对应进程已退出" % run_id)
        elif state == "live":
            issues.append(
                "活跃 code run[%s] 进程身份无法确认" % run_id)
        else:
            issues.append(
                "活跃 code run[%s] 进程身份不可读或未知" % run_id)
    if not active:
        return _check(
            "data.code-workspaces.processes", "ok",
            "无活跃 code run 进程需要检查",
            {"observations": []})
    if issues:
        return _check(
            "data.code-workspaces.processes", "warn",
            "%d/%d 个活跃 code run 的进程身份异常" % (
                len(issues), len(active)),
            {"issues": _limit_issues(issues), "observations": observations})
    if unstarted == len(active):
        return _check(
            "data.code-workspaces.processes", "skip",
            "%d 个活跃 code run 尚未启动进程（可能处于 setup/readiness）" %
            len(active),
            {"observations": observations})
    return _check(
        "data.code-workspaces.processes", "ok",
        "%d 个活跃 code run 进程身份匹配%s" % (
            len(active) - unstarted,
            "，%d 个尚未启动" % unstarted if unstarted else ""),
        {"observations": observations})


def _orphan_worktree_directories(state_dir, parsed):
    referenced = set()
    roots = [state_dir / "code" / "worktrees"]
    for run in (parsed or {}).get("runs", {}).values():
        raw = str(run.get("worktree") or "").strip()
        if not raw:
            continue
        path = Path(raw).expanduser()
        try:
            resolved = path.resolve()
        except OSError:
            resolved = path
        referenced.add(str(resolved))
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
            try:
                resolved = entry.resolve()
            except OSError:
                resolved = entry
            key = str(resolved)
            if key in seen:
                continue
            seen.add(key)
            if key in referenced:
                continue
            orphans.append({
                "path": str(entry),
                "name": entry.name,
                "root": str(root),
                "reason": "unregistered_in_code_workspace_store",
            })
    return orphans


def _validate_code_worktrees(state_dir, parsed):
    if not parsed:
        return _check(
            "data.code-workspaces.worktrees", "skip",
            "无可校验的 code-workspace 状态")
    issues = []
    warnings = []
    missing_terminal = 0
    for run_id, run, worktree_path, workspace in parsed["worktreeRuns"]:
        if worktree_path is None:
            continue
        status = run.get("status")
        worktree_state = run.get("worktreeState")
        released = bool(run.get("worktreeReleasedAt")) or (
            worktree_state == "released")
        exists = worktree_path.is_dir()
        if run.get("projectMode") == "folder":
            if not exists:
                if workspace and workspace.get("path") and Path(
                        str(workspace["path"])).expanduser().is_dir():
                    # A folder run normally has the same path as workspace.
                    continue
                if status in CODE_ACTIVE_STATUSES:
                    issues.append(
                        "活跃 folder code run[%s] 的目录不存在" % run_id)
                else:
                    warnings.append(
                        "folder code run[%s] 的目录不存在" % run_id)
            if worktree_state == "released" and status in CODE_ACTIVE_STATUSES:
                issues.append(
                    "活跃 code run[%s] 被标记为 released" % run_id)
            continue
        if not exists:
            if status in CODE_ACTIVE_STATUSES and not released:
                issues.append(
                    "活跃 Git code run[%s] 的 worktree 目录不存在" % run_id)
            elif not released:
                missing_terminal += 1
                if worktree_state == "released":
                    pass
                else:
                    warnings.append(
                        "code run[%s] 的 worktree 目录不存在且未标记已释放" %
                        run_id)
        if status in CODE_ACTIVE_STATUSES and released:
            issues.append(
                "活跃 code run[%s] 被标记为 released" % run_id)
    orphans = _orphan_worktree_directories(state_dir, parsed)
    if orphans:
        warnings.append(
            "发现 %d 个未被 code-workspaces.json 引用的 AO-owned worktree 目录" %
            len(orphans))
    if issues or warnings:
        status = "error" if issues else "warn"
    else:
        status = "ok"
    summary_bits = []
    if issues:
        summary_bits.append("%d 个活跃 worktree 缺失/状态异常" % len(issues))
    if orphans:
        summary_bits.append("%d 个孤儿 worktree 目录" % len(orphans))
    if missing_terminal and not orphans:
        summary_bits.append("%d 个保留目录缺失" % missing_terminal)
    summary = "；".join(summary_bits) if summary_bits else (
        "worktree 目录存在性与孤儿检测正常")
    details = {
        "orphans": orphans[:50],
        "orphanCount": len(orphans),
    }
    if issues:
        details["issues"] = _limit_issues(issues)
    if warnings:
        details["warnings"] = _limit_issues(warnings)
    return _check(
        "data.code-workspaces.worktrees", status, summary, details)


def _collect_leak_secrets(state_dir, home_dir, providers_data, providers_path):
    """Collect secret values for existence scanning; never return them."""
    secrets = set()
    if isinstance(providers_data, dict):
        _collect_secret_strings(providers_data, secrets, in_providers=True)
    token_file = state_dir / "browser-session.token"
    try:
        token = token_file.read_text(encoding="utf-8", errors="ignore").strip()
        if token:
            secrets.add(token)
    except OSError:
        pass
    for env_name in ("AGENT_OFFICE_SESSION_TOKEN", "BRIDGE_TOKEN"):
        value = str(os.environ.get(env_name) or "").strip()
        if value:
            secrets.add(value)
    remote_hosts_path = state_dir / "remote-hosts.json"
    status, remote_data, _ = _load_json_file(
        remote_hosts_path, max_bytes=MAX_REMOTE_HOSTS_BYTES)
    if status == "ok" and isinstance(remote_data, dict):
        _collect_secret_strings(remote_data, secrets, in_providers=False)

    excluded = set()
    for path in (providers_path, token_file, remote_hosts_path):
        try:
            excluded.add(str(path.resolve()))
        except OSError:
            excluded.add(str(path))
    return {value for value in secrets if len(value) >= 4}, excluded


def _scan_state_for_secrets(state_dir, secrets, excluded):
    leaks = []
    scanned = 0
    skipped = 0
    if not secrets:
        return {
            "scannedFiles": 0,
            "skippedFiles": 0,
            "leaks": [],
            "secretCount": 0,
            "summary": "没有可用的密钥值，跳过泄露扫描",
            "status": "skip",
        }
    try:
        walk_roots = list(os.walk(str(state_dir), followlinks=False))
    except OSError:
        return {
            "scannedFiles": 0,
            "skippedFiles": 0,
            "leaks": [],
            "secretCount": len(secrets),
            "summary": "state_dir 无法遍历，跳过泄露扫描",
            "status": "warn",
        }
    for root, dirs, files in walk_roots:
        dirs[:] = sorted(
            name for name in dirs
            if not Path(root, name).is_symlink())
        for name in sorted(files):
            path = Path(root) / name
            if path.is_symlink():
                skipped += 1
                continue
            try:
                resolved = str(path.resolve())
            except OSError:
                resolved = str(path)
            if resolved in excluded:
                skipped += 1
                continue
            suffix = path.suffix.lower()
            if suffix in _BINARY_EXTENSIONS:
                skipped += 1
                continue
            if suffix and suffix not in _TEXT_EXTENSIONS:
                skipped += 1
                continue
            try:
                info = path.stat()
            except OSError:
                skipped += 1
                continue
            if info.st_size > MAX_SCAN_BYTES:
                skipped += 1
                continue
            try:
                raw = path.read_bytes()
            except OSError:
                skipped += 1
                continue
            if b"\x00" in raw:
                skipped += 1
                continue
            text = raw.decode("utf-8", errors="ignore")
            scanned += 1
            total = 0
            for secret in secrets:
                total += text.count(secret)
            if total:
                leaks.append({"path": str(path), "count": total})
    if leaks:
        status = "error"
        summary = "疑似泄露 %d 处，涉及 %d 个文件（已脱敏）" % (
            sum(item["count"] for item in leaks), len(leaks))
    elif scanned:
        status = "ok"
        summary = "已扫描 %d 个 state 文本/日志文件，未发现密钥值" % scanned
    else:
        status = "skip"
        summary = "state_dir 中没有可扫描的文本/日志文件"
    leaks.sort(key=lambda item: (-item["count"], item["path"]))
    return {
        "scannedFiles": scanned,
        "skippedFiles": skipped,
        "leaks": leaks[:100],
        "secretCount": len(secrets),
        "summary": summary,
        "status": status,
    }


def _json_type_name(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return ""


def _top_level_type_counts(data):
    counts = {key: 0 for key in JSON_TYPE_KEYS}
    if not isinstance(data, dict):
        return counts
    for value in data.values():
        key = _json_type_name(value)
        if key in counts:
            counts[key] += 1
    return counts


def _bridge_state_check(state_dir):
    path = state_dir / "bridge-state.json"
    status, data, error, size = _load_json_file_detailed(
        path, max_bytes=MAX_BRIDGE_STATE_BYTES)
    if status == "missing":
        return _check(
            "data.bridge-state", "skip",
            "未发现 bridge-state.json（跳过，不计入错误）")
    if status == "oversized":
        return _check(
            "data.bridge-state", "warn",
            "bridge-state.json 超过安全读取上限（%d bytes），"
            "跳过解析" % MAX_BRIDGE_STATE_BYTES,
            {"sizeBytes": size, "oversized": True})
    if status == "error":
        return _check(
            "data.bridge-state", "error", error, {"sizeBytes": size})
    if not isinstance(data, dict):
        return _check(
            "data.bridge-state", "error",
            "bridge-state.json 顶层必须是 JSON 对象",
            {"sizeBytes": size})
    key_count = len(data)
    type_counts = _top_level_type_counts(data)
    return _check(
        "data.bridge-state", "ok",
        "bridge-state.json 顶层对象可解析：%d 个键" % key_count,
        {
            "sizeBytes": size,
            "keyCount": key_count,
            "topLevelTypes": type_counts,
        })


def _remote_host_shape_issues(data):
    issues = 0
    for key, expected in REMOTE_HOST_FIELD_SHAPES.items():
        if key not in data:
            continue
        value = data[key]
        if expected == "integer":
            matches = isinstance(value, int) and not isinstance(value, bool)
        elif expected == "object":
            matches = isinstance(value, dict)
        elif expected == "array":
            matches = isinstance(value, list)
        else:
            matches = False
        if not matches:
            issues += 1
    return issues


def _remote_hosts_check(state_dir):
    path = state_dir / "remote-hosts.json"
    status, data, error, size = _load_json_file_detailed(
        path, max_bytes=MAX_REMOTE_HOSTS_BYTES)
    if status == "missing":
        return _check(
            "data.remote-hosts", "skip",
            "未发现 remote-hosts.json（跳过，不计入错误）")
    if status == "oversized":
        return _check(
            "data.remote-hosts", "warn",
            "remote-hosts.json 超过安全读取上限（%d bytes），"
            "跳过解析" % MAX_REMOTE_HOSTS_BYTES,
            {"sizeBytes": size, "oversized": True})
    if status == "error":
        return _check(
            "data.remote-hosts", "error", error, {"sizeBytes": size})
    if not isinstance(data, dict):
        return _check(
            "data.remote-hosts", "error",
            "remote-hosts.json 顶层必须是 JSON 对象",
            {"sizeBytes": size})
    key_count = len(data)
    type_counts = _top_level_type_counts(data)
    shape_issues = _remote_host_shape_issues(data)
    details = {
        "sizeBytes": size,
        "keyCount": key_count,
        "topLevelTypes": type_counts,
        "shapeIssueCount": shape_issues,
    }
    if shape_issues:
        return _check(
            "data.remote-hosts", "error",
            "remote-hosts.json 有 %d 个已知字段不符合对象/数组结构" %
            shape_issues,
            details)
    return _check(
        "data.remote-hosts", "ok",
        "remote-hosts.json 顶层对象及已知字段形状可解析："
        "%d 个键" % key_count,
        details)


class _CopyLimitExceeded(Exception):
    pass


def _copy_file_limited(source, destination, max_bytes):
    copied = 0
    with source.open("rb") as src, destination.open("wb") as dst:
        while True:
            allowance = max(0, max_bytes - copied)
            chunk = src.read(min(SQLITE_COPY_CHUNK_BYTES, allowance + 1))
            if not chunk:
                break
            copied += len(chunk)
            if copied > max_bytes:
                raise _CopyLimitExceeded()
            dst.write(chunk)
    return copied


def _sqlite_integrity_check(state_dir):
    db_path = state_dir / SQLITE_DB_FILENAME
    try:
        db_info = db_path.stat()
    except FileNotFoundError:
        return _check(
            "data.sqlite.integrity", "skip",
            "未发现 agent-office.db（跳过，不计入错误）")
    except OSError as exc:
        return _check(
            "data.sqlite.integrity", "error",
            "无法读取 agent-office.db：%s" % type(exc).__name__,
            {"quickCheck": "failed"})
    db_size = max(0, int(db_info.st_size))
    if not stat.S_ISREG(db_info.st_mode):
        return _check(
            "data.sqlite.integrity", "error",
            "agent-office.db 不是普通文件",
            {"sizeBytes": db_size, "quickCheck": "failed"})
    source_files = [(db_path, db_info)]
    for suffix in SQLITE_SIDECAR_SUFFIXES:
        sidecar = db_path.with_name(db_path.name + suffix)
        try:
            sidecar_info = sidecar.stat()
        except FileNotFoundError:
            continue
        except OSError as exc:
            return _check(
                "data.sqlite.integrity", "error",
                "无法读取 SQLite 伴随文件：%s" % type(exc).__name__,
                {"sizeBytes": db_size, "quickCheck": "failed"})
        if not stat.S_ISREG(sidecar_info.st_mode):
            return _check(
                "data.sqlite.integrity", "error",
                "SQLite 伴随文件不是普通文件",
                {"sizeBytes": db_size, "quickCheck": "failed"})
        source_files.append((sidecar, sidecar_info))
    sidecar_count = len(source_files) - 1
    total_size = sum(
        max(0, int(info.st_size)) for _path, info in source_files)
    if db_size > MAX_SQLITE_BYTES or total_size > MAX_SQLITE_BYTES:
        return _check(
            "data.sqlite.integrity", "warn",
            "SQLite 数据库及伴随文件超过安全上限（%d bytes），"
            "跳过完整性校验" %
            MAX_SQLITE_BYTES,
            {
                "sizeBytes": db_size,
                "sidecarCount": sidecar_count,
                "quickCheck": "skipped",
                "oversized": True,
            })
    try:
        temp_context = tempfile.TemporaryDirectory(
            prefix="ao-health-sqlite-")
    except OSError as exc:
        return _check(
            "data.sqlite.integrity", "error",
            "SQLite 临时目录创建失败：%s" % type(exc).__name__,
            {
                "sizeBytes": db_size,
                "sidecarCount": sidecar_count,
                "quickCheck": "failed",
            })
    with temp_context as temp_dir:
        temp_root = Path(temp_dir)
        remaining = MAX_SQLITE_BYTES
        for source, _info in source_files:
            target = temp_root / source.name
            try:
                copied = _copy_file_limited(source, target, remaining)
            except _CopyLimitExceeded:
                return _check(
                    "data.sqlite.integrity", "warn",
                    "SQLite 数据库及伴随文件超过安全上限（%d bytes），"
                    "跳过完整性校验" %
                    MAX_SQLITE_BYTES,
                    {
                        "sizeBytes": db_size,
                        "sidecarCount": sidecar_count,
                        "quickCheck": "skipped",
                        "oversized": True,
                    })
            except OSError as exc:
                return _check(
                    "data.sqlite.integrity", "error",
                    "SQLite 临时只读副本创建失败：%s" %
                    type(exc).__name__,
                    {
                        "sizeBytes": db_size,
                        "sidecarCount": sidecar_count,
                        "quickCheck": "failed",
                    })
            remaining -= copied
        copy_path = temp_root / db_path.name
        conn = None
        timed_out = [False]
        deadline = time.monotonic() + SQLITE_CHECK_TIMEOUT_SECONDS

        def _progress():
            if time.monotonic() > deadline:
                timed_out[0] = True
                return 1
            return 0

        try:
            conn = sqlite3.connect(
                str(copy_path),
                timeout=float(SQLITE_BUSY_TIMEOUT_MS) / 1000.0)
            conn.execute(
                "PRAGMA busy_timeout = %d" % SQLITE_BUSY_TIMEOUT_MS)
            conn.execute("PRAGMA query_only = ON")
            conn.set_progress_handler(_progress, 10000)
            quick_rows = conn.execute("PRAGMA quick_check").fetchall()
            quick_values = [
                str(row[0]).strip().lower() for row in quick_rows if row]
            if len(quick_values) != 1 or quick_values[0] != "ok":
                return _check(
                    "data.sqlite.integrity", "error",
                    "SQLite quick_check 未通过（结果已脱敏）",
                    {
                        "sizeBytes": db_size,
                        "sidecarCount": sidecar_count,
                        "quickCheck": "failed",
                    })
            try:
                mode_row = conn.execute("PRAGMA journal_mode").fetchone()
                journal_mode = (
                    str(mode_row[0] or "").strip().lower()
                    if mode_row else "")
                if journal_mode not in SQLITE_JOURNAL_MODES:
                    journal_mode = "unknown"
            except sqlite3.Error:
                journal_mode = "unknown"
            table_rows = conn.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
            table_names = [
                row[0] for row in table_rows
                if row and isinstance(row[0], str)
            ]
            row_count = 0
            for table_name in table_names:
                quoted = '"' + table_name.replace('"', '""') + '"'
                count_row = conn.execute(
                    "SELECT COUNT(*) FROM " + quoted).fetchone()
                if count_row and count_row[0] is not None:
                    row_count += max(0, int(count_row[0]))
            return _check(
                "data.sqlite.integrity", "ok",
                "SQLite quick_check 通过：%d 张表，共 %d 行"
                "（journal_mode=%s）" % (
                    len(table_names), row_count, journal_mode),
                {
                    "sizeBytes": db_size,
                    "sidecarCount": sidecar_count,
                    "tableCount": len(table_names),
                    "rowCount": row_count,
                    "journalMode": journal_mode,
                    "quickCheck": "ok",
                })
        except (sqlite3.Error, OSError) as exc:
            if timed_out[0]:
                return _check(
                    "data.sqlite.integrity", "warn",
                    "SQLite 校验超时（%d 秒），未完成完整性检查" %
                    int(SQLITE_CHECK_TIMEOUT_SECONDS),
                    {
                        "sizeBytes": db_size,
                        "sidecarCount": sidecar_count,
                        "quickCheck": "skipped",
                    })
            return _check(
                "data.sqlite.integrity", "error",
                "SQLite 完整性校验失败：%s" % type(exc).__name__,
                {
                    "sizeBytes": db_size,
                    "sidecarCount": sidecar_count,
                    "quickCheck": "failed",
                })
        finally:
            if conn is not None:
                try:
                    conn.close()
                except sqlite3.Error:
                    pass


def _evidence_check(state_dir):
    present = 0
    json_valid = 0
    missing = 0
    invalid = 0
    json_present = 0
    for filename in ("evidence.json", "evidence.anchor"):
        status, data, _error, _size = _load_json_file_detailed(
            state_dir / filename, max_bytes=MAX_EVIDENCE_JSON_BYTES)
        if status == "missing":
            missing += 1
            continue
        json_present += 1
        present += 1
        if status == "ok" and isinstance(data, dict):
            json_valid += 1
        else:
            invalid += 1
    if json_present == 0:
        return _check(
            "data.evidence", "skip",
            "未发现 evidence.json 与 evidence.anchor"
            "（跳过，未校验签名）")
    key_path = state_dir / "evidence.key"
    try:
        key_info = key_path.stat()
    except FileNotFoundError:
        missing += 1
    except OSError:
        invalid += 1
    else:
        present += 1
        if not stat.S_ISREG(key_info.st_mode):
            invalid += 1
    details = {
        "presentCount": present,
        "jsonValidCount": json_valid,
        "missingCount": missing,
        "invalidFileCount": invalid,
    }
    if missing or invalid:
        return _check(
            "data.evidence", "warn",
            "evidence 文件不完整或无法解析（%d 个缺失，%d 个无效；"
            "仅结构检查，未校验签名）" %
            (missing, invalid),
            details)
    return _check(
        "data.evidence", "ok",
        "evidence.json 与 evidence.anchor 可解析，evidence.key 存在"
        "（仅结构检查，未校验签名）",
        details)


def _backup_check(state_dir):
    backup_dir = state_dir / "backups"
    try:
        dir_info = backup_dir.stat()
    except FileNotFoundError:
        return _check(
            "data.backups", "skip",
            "未发现 backups/（信息性，跳过）")
    except OSError as exc:
        return _check(
            "data.backups", "warn",
            "backups/ 无法读取：%s" % type(exc).__name__)
    if not stat.S_ISDIR(dir_info.st_mode):
        return _check(
            "data.backups", "warn",
            "backups 路径不是目录（信息性）")
    count = 0
    total_bytes = 0
    latest = 0.0
    read_errors = 0

    def _on_walk_error(_exc):
        nonlocal read_errors
        read_errors += 1

    try:
        for root, dirs, files in os.walk(
                str(backup_dir), followlinks=False,
                onerror=_on_walk_error):
            dirs[:] = [
                name for name in dirs
                if not (Path(root) / name).is_symlink()
            ]
            for name in files:
                path = Path(root) / name
                if path.is_symlink():
                    continue
                try:
                    info = path.stat()
                except OSError:
                    read_errors += 1
                    continue
                if not stat.S_ISREG(info.st_mode):
                    continue
                count += 1
                total_bytes += max(0, int(info.st_size))
                latest = max(latest, info.st_mtime)
    except OSError:
        read_errors += 1
    latest_iso = _mtime_iso(latest) if count else ""
    details = {
        "count": count,
        "totalBytes": total_bytes,
        "latestAt": latest_iso,
    }
    if read_errors:
        return _check(
            "data.backups", "warn",
            "backups/ 部分内容无法读取（%d 处，信息性）" %
            read_errors,
            details)
    if count:
        return _check(
            "data.backups", "ok",
            "%d 个备份文件，共 %d bytes，最新 %s" % (
                count, total_bytes, latest_iso),
            details)
    return _check(
        "data.backups", "ok",
        "backups/ 存在，但未发现备份文件（信息性）",
        details)


def _secret_permissions_check(state_dir):
    token_file = state_dir / "browser-session.token"
    if not token_file.exists():
        return _check(
            "data.secrets.permissions", "skip",
            "未发现 browser-session.token")
    mode = _safe_mode(token_file)
    warnings = []
    if token_file.is_symlink():
        warnings.append("browser-session.token 是符号链接")
    if mode != 0o600:
        warnings.append(
            "browser-session.token 权限 %s，应为 0600" % _mode_text(mode))
    state_mode = _safe_mode(state_dir)
    if state_mode is not None and state_mode & 0o077:
        warnings.append(
            "state_dir 权限 %s，建议收紧为 0700" % _mode_text(state_mode))
    if warnings:
        return _check(
            "data.secrets.permissions", "warn",
            "；".join(warnings),
            {"path": str(token_file), "fileMode": _mode_text(mode),
             "stateDirMode": _mode_text(state_mode)})
    return _check(
        "data.secrets.permissions", "ok",
        "browser-session.token 与 state_dir 权限符合安全建议")


def _inspect_providers(providers_path, searched_paths):
    result = {
        "path": str(providers_path),
        "searched": [str(item) for item in searched_paths],
        "raw": None,
        "entries": {},
        "parse_error": "",
        "missing": False,
    }
    status, raw, error = _load_json_file(providers_path)
    if status == "missing":
        result["missing"] = True
        result["parse_error"] = "未找到 providers.json"
        return result
    if status == "error":
        result["parse_error"] = error
        return result
    result["raw"] = raw
    if not isinstance(raw, dict):
        result["parse_error"] = "providers.json 顶层必须是 JSON 对象"
        return result
    entries, error = _provider_entries(raw)
    if error:
        result["parse_error"] = error
        return result
    result["entries"] = entries
    return result


def _provider_permissions_check(path):
    file_mode = _safe_mode(path)
    dir_mode = _safe_mode(path.parent)
    permission_warnings = []
    if path.is_symlink():
        permission_warnings.append("providers.json 是符号链接")
    if file_mode != 0o600:
        permission_warnings.append(
            "警告：providers.json 权限 %s，应为 0600" %
            _mode_text(file_mode))
    if dir_mode is not None and dir_mode & 0o077:
        permission_warnings.append(
            "providers.json 所在目录权限 %s，建议 0700" %
            _mode_text(dir_mode))
    if permission_warnings:
        return _check(
            "sources.providers.permissions", "warn",
            "；".join(permission_warnings),
            {"path": str(path), "fileMode": _mode_text(file_mode),
             "directoryMode": _mode_text(dir_mode)})
    return _check(
        "sources.providers.permissions", "ok",
        "providers.json 为 0600，所在目录权限符合 0700 建议",
        {"path": str(path), "fileMode": _mode_text(file_mode),
         "directoryMode": _mode_text(dir_mode)})


def _validate_providers(provider_info):
    path = Path(provider_info.get("path") or "")
    if provider_info.get("missing"):
        searched = ", ".join(provider_info.get("searched") or [])
        return (
            _check(
                "sources.providers.file", "skip",
                "未发现 providers.json（已查找：%s）" % searched,
                {"searched": provider_info.get("searched") or []}),
            _check(
                "sources.providers.permissions", "skip",
                "providers.json 不存在，跳过权限检查"),
            _check(
                "sources.providers.structure", "skip",
                "providers.json 不存在，跳过结构检查"),
        )
    if provider_info.get("parse_error"):
        return (
            _check(
                "sources.providers.file", "error",
                provider_info["parse_error"],
                {"path": str(path)}),
            _provider_permissions_check(path),
            _check(
                "sources.providers.structure", "skip",
                "文件无法解析，跳过结构检查"),
        )
    file_check = _check(
        "sources.providers.file", "ok",
        "providers.json JSON 可解析",
        {"path": str(path)})
    permissions_check = _provider_permissions_check(path)
    entries = provider_info.get("entries") or {}
    issues = []
    warnings = []
    safe_providers = []
    placeholder_count = 0
    usable_key_count = 0
    for provider_id, cfg in entries.items():
        try:
            provider_id = str(provider_id)
        except Exception:
            issues.append("provider id 无法转换")
            continue
        if not provider_id.strip() or not _PROVIDER_ID_RE.fullmatch(provider_id):
            issues.append("provider id 非法：%r" % (provider_id,))
        if not isinstance(cfg, dict):
            issues.append(
                "provider[%s] 配置必须是对象" % provider_id[:80])
            continue
        name = cfg.get("name")
        if name is not None and not isinstance(name, str):
            issues.append("provider[%s].name 必须是字符串" % provider_id[:80])
            name = ""
        display_name = _text(name or provider_id, 120)
        base_url = cfg.get("baseUrl")
        safe_base = ""
        if base_url is not None:
            if not isinstance(base_url, str):
                issues.append(
                    "provider[%s].baseUrl 必须是字符串" % provider_id[:80])
            elif base_url.strip():
                # An empty baseUrl is valid: bridge.py falls back to the
                # built-in provider catalog or environment endpoint at call
                # time (see provider_settings()).
                try:
                    parsed = urlsplit(base_url.strip())
                    has_userinfo = bool(parsed.username or parsed.password)
                    if (parsed.scheme not in ("http", "https") or
                            not parsed.hostname):
                        issues.append(
                            "provider[%s].baseUrl 不是 http(s) URL" %
                            provider_id[:80])
                    else:
                        safe_base = _url_host_summary(base_url)
                        if not safe_base:
                            issues.append(
                                "provider[%s].baseUrl 主机或端口非法" %
                                provider_id[:80])
                        if has_userinfo:
                            warnings.append(
                                "provider[%s].baseUrl 包含 userinfo，已脱敏" %
                                provider_id[:80])
                except ValueError:
                    issues.append(
                        "provider[%s].baseUrl 无法解析" % provider_id[:80])
        model = cfg.get("model")
        if model is not None and not isinstance(model, str):
            issues.append("provider[%s].model 必须是字符串" % provider_id[:80])
        api_key = cfg.get("apiKey")
        if "apiKey" in cfg:
            if not isinstance(api_key, str):
                issues.append(
                    "provider[%s].apiKey 必须是字符串" % provider_id[:80])
            elif not api_key.strip() or _is_placeholder_secret(api_key):
                # Default catalogs legitimately ship empty/placeholder keys
                # for unused providers; only flag when no provider has a
                # usable key at all.
                placeholder_count += 1
            else:
                usable_key_count += 1
        safe_providers.append({
            "id": _text(provider_id, 80),
            "name": _text(display_name, 120),
            "baseUrl": safe_base,
        })
    if entries and usable_key_count == 0:
        warnings.append(
            "没有配置可用 apiKey 的 provider（空/占位 key 共 %d 个，未输出值）" %
            placeholder_count)
    if issues:
        structure_status = "error"
        structure_summary = "%d 个 provider 配置结构问题" % len(issues)
    elif warnings:
        structure_status = "warn"
        structure_summary = (
            "%d 个 provider；%d 条提示" % (len(entries), len(warnings)))
    else:
        structure_status = "ok"
        structure_summary = (
            "%d 个 provider 配置结构合法（可用 key %d 个，未输出值）" % (
                len(entries), usable_key_count))
    structure_details = {
        "count": len(entries),
        "providers": sorted(
            safe_providers, key=lambda item: item["id"])[:100],
        "placeholderKeyCount": placeholder_count,
        "usableKeyCount": usable_key_count,
    }
    if issues:
        structure_details["issues"] = _limit_issues(issues)
    if warnings:
        structure_details["warnings"] = _limit_issues(warnings)
    structure_check = _check(
        "sources.providers.structure", structure_status,
        structure_summary, structure_details)
    return file_check, permissions_check, structure_check


def _short_version(path):
    env = os.environ.copy()
    if local_agents is not None:
        path_env = getattr(local_agents, "path_env", None)
        if callable(path_env):
            try:
                env["PATH"] = path_env()
            except Exception:
                pass
    try:
        proc = subprocess.run(
            [str(path), "--version"],
            capture_output=True,
            text=True,
            timeout=AGENT_VERSION_TIMEOUT_SECONDS,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return "", "版本探测超时"
    except OSError as exc:
        return "", "无法执行：%s" % type(exc).__name__
    output = ((proc.stdout or "") + " " + (proc.stderr or "")).strip()
    first = output.splitlines()[0].strip() if output else ""
    if proc.returncode != 0:
        return "", _text(first or "版本探测返回非零", 160)
    return _text(first, 160), ""


def _local_agents_check():
    if local_agents is None:
        return _check(
            "sources.local-agents", "skip",
            "local_agents.py 不可用，跳过本机 Agent 探测")
    candidates = getattr(local_agents, "_CANDIDATES", None)
    search = getattr(local_agents, "_search_path", None)
    if not isinstance(candidates, (list, tuple)) or not callable(search):
        return _check(
            "sources.local-agents", "skip",
            "local_agents.py 探测接口不可用，跳过")
    agents = []
    warnings = []
    for item in candidates:
        if not isinstance(item, dict):
            continue
        bin_name = _text(item.get("bin"), 80)
        if not bin_name:
            continue
        try:
            path = search(bin_name)
        except Exception:
            path = ""
        if not path:
            continue
        command_path = Path(str(path))
        executable = command_path.is_file() and os.access(
            str(command_path), os.X_OK)
        version, error = "", ""
        if executable:
            version, error = _short_version(command_path)
        else:
            error = "文件不存在或不可执行"
        available = bool(executable and version)
        agents.append({
            "id": _text(item.get("id"), 80),
            "name": _text(item.get("name") or item.get("id"), 120),
            "path": str(command_path),
            "executable": bool(executable),
            "version": version,
            "available": available,
        })
        if not available:
            warnings.append(
                "%s 存在但不可用：%s" % (
                    _text(item.get("name") or item.get("id"), 80),
                    error or "未取得版本"))
    if not agents:
        return _check(
            "sources.local-agents", "skip",
            "未在 PATH/常见安装目录发现已知本机 Agent（不计错误）",
            {"agents": [], "knownCount": len(candidates)})
    available_count = sum(1 for row in agents if row["available"])
    if available_count:
        status = "ok"
        summary = "发现 %d 个可用本机 Agent：%s" % (
            available_count,
            "、".join(
                "%s %s" % (row["name"], row["version"])
                for row in agents if row["available"])[:800])
        warnings = warnings if warnings else []
    else:
        status = "warn"
        summary = "发现 %d 个本机 Agent 文件，但没有可用版本" % len(agents)
    details = {"agents": agents, "availableCount": available_count}
    if warnings:
        details["warnings"] = _limit_issues(warnings)
    if status == "ok" and warnings:
        status = "warn"
    return _check("sources.local-agents", status, summary, details)


def _run_git(path, *args):
    env = os.environ.copy()
    env.update({
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
        "LC_ALL": "C",
    })
    try:
        proc = subprocess.run(
            ["git", "-C", str(path)] + list(args),
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_SECONDS,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return 124, "", "git timeout"
    except OSError as exc:
        return 127, "", type(exc).__name__
    return proc.returncode, proc.stdout or "", proc.stderr or ""


def _workspace_source_entries(code_parsed, workspace_root):
    entries = []
    seen = set()
    workspaces = (code_parsed or {}).get("workspaces", {})
    runs = (code_parsed or {}).get("runs", {})
    for workspace_id, workspace in workspaces.items():
        raw_path = str(workspace.get("path") or "").strip()
        if not raw_path:
            continue
        normalized = os.path.normpath(str(Path(raw_path).expanduser()))
        if normalized in seen:
            continue
        seen.add(normalized)
        active = any(
            str(run.get("workspaceId") or "") == workspace_id and
            (run.get("status") in CODE_ACTIVE_STATUSES or
             (run.get("status") not in ("done", "failed", "stopped") and
              not run.get("worktreeReleasedAt") and
              run.get("worktreeState") != "released"))
            for run in runs.values()
        )
        entries.append({
            "id": workspace_id,
            "name": _text(workspace.get("name") or workspace_id, 120),
            "path": raw_path,
            "projectMode": workspace.get("projectMode") or "git",
            "referencedByActiveRun": bool(active),
            "runs": [
                run for run in runs.values()
                if str(run.get("workspaceId") or "") == workspace_id
            ],
        })
    if workspace_root:
        roots = (workspace_root if isinstance(workspace_root, (list, tuple))
                 else [workspace_root])
        for index, root in enumerate(roots):
            raw_path = str(Path(str(root)).expanduser())
            if not raw_path or raw_path in seen:
                continue
            seen.add(raw_path)
            entries.append({
                "id": "workspace-root-%d" % (index + 1),
                "name": Path(raw_path).name or raw_path,
                "path": raw_path,
                "projectMode": "git",
                "referencedByActiveRun": False,
                "runs": [],
            })
    return entries


def _sanitize_remotes(raw_stdout):
    remotes = {}
    for line in (raw_stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        name = parts[0]
        url = parts[1]
        if name not in remotes:
            remotes[name] = _redact_remote_url(url)
    return [
        {"name": name, "url": url}
        for name, url in sorted(remotes.items())
    ]


def _workspace_sources_check(code_parsed, workspace_root, state_dir, skip_git):
    entries = _workspace_source_entries(code_parsed, workspace_root)
    if not entries:
        return (
            _check(
                "sources.workspaces", "skip",
                "没有已登记的 workspace 路径可检查"),
            _check(
                "sources.git", "skip",
                "没有 workspace 可执行 Git 检查"),
        )
    workspace_issues = []
    workspace_warnings = []
    git_issues = []
    git_warnings = []
    workspace_results = []
    git_results = []
    for entry in entries:
        path = Path(entry["path"]).expanduser()
        result = {
            "id": entry["id"],
            "name": entry["name"],
            "path": str(path),
            "projectMode": entry["projectMode"],
            "exists": path.exists(),
            "isDirectory": path.is_dir(),
            "referencedByActiveRun": entry["referencedByActiveRun"],
        }
        if not path.exists() or not path.is_dir():
            message = "workspace 路径不存在或不是目录：%s" % path
            if entry["referencedByActiveRun"]:
                workspace_issues.append(message + "（被活跃运行引用）")
            else:
                workspace_warnings.append(message)
            result["status"] = "error" if entry["referencedByActiveRun"] else "warn"
            workspace_results.append(result)
            continue
        result["status"] = "ok"
        workspace_results.append(result)
        if skip_git:
            git_results.append({
                "id": entry["id"],
                "path": str(path),
                "skipped": True,
                "reason": "--skip-git",
            })
            continue
        if entry["projectMode"] == "folder":
            git_results.append({
                "id": entry["id"],
                "path": str(path),
                "projectMode": "folder",
                "skipped": True,
                "reason": "folder project intentionally has no Git worktree",
            })
            continue
        code, out, err = _run_git(path, "rev-parse", "--show-toplevel")
        if code != 0 or not out.strip():
            message = "workspace 不是有效 Git 仓库：%s" % path
            if entry["referencedByActiveRun"]:
                git_issues.append(message + "（被活跃运行引用）")
            else:
                git_warnings.append(message)
            git_results.append({
                "id": entry["id"], "path": str(path),
                "valid": False, "error": _text(err or "not a git repository", 200),
            })
            continue
        repo_top = str(Path(out.strip()).resolve())
        _, remote_out, _ = _run_git(path, "remote", "-v")
        remotes = _sanitize_remotes(remote_out)
        branch_code, branch_out, _ = _run_git(
            path, "symbolic-ref", "--short", "-q", "HEAD")
        branch = branch_out.strip() if branch_code == 0 else ""
        wt_code, wt_out, wt_err = _run_git(
            path, "worktree", "list", "--porcelain")
        git_worktrees = _parse_worktree_porcelain(wt_out) \
            if wt_code == 0 else []
        git_wt_paths = {}
        branch_counts = {}
        for wt in git_worktrees:
            wt_path = wt.get("path") or ""
            if wt_path:
                try:
                    wt_path = str(Path(wt_path).resolve())
                except OSError:
                    pass
                git_wt_paths[wt_path] = wt
            wt_branch = wt.get("branch") or ""
            if wt_branch:
                branch_counts[wt_branch] = branch_counts.get(wt_branch, 0) + 1
        duplicate_git_branches = sorted(
            name for name, count in branch_counts.items() if count > 1)
        state_missing_in_git = []
        state_active_missing = []
        for run in entry["runs"]:
            raw_worktree = str(run.get("worktree") or "").strip()
            if not raw_worktree:
                continue
            run_path = Path(raw_worktree).expanduser()
            try:
                run_key = str(run_path.resolve())
            except OSError:
                run_key = str(run_path)
            released = bool(run.get("worktreeReleasedAt")) or (
                run.get("worktreeState") == "released")
            if run_key not in git_wt_paths:
                if run_path.is_dir() and not released:
                    state_missing_in_git.append(run_key)
                    if run.get("status") in CODE_ACTIVE_STATUSES:
                        state_active_missing.append(run_key)
                elif not released and run.get("status") in CODE_ACTIVE_STATUSES:
                    state_active_missing.append(run_key)
        if duplicate_git_branches:
            git_warnings.append(
                "%s 存在重复检出分支：%s" % (
                    path, ", ".join(duplicate_git_branches)))
        if state_active_missing:
            git_issues.append(
                "%s 的活跃运行 worktree 未在 git worktree list 中登记" % path)
        elif state_missing_in_git:
            git_warnings.append(
                "%s 有 %d 个 state worktree 未在 Git 登记" % (
                    path, len(state_missing_in_git)))
        if wt_code != 0:
            git_warnings.append(
                "无法读取 %s 的 git worktree list：%s" % (
                    path, _text(wt_err or "git failed", 160)))
        # Any AO-owned orphan worktree is already reported under data.
        orphan_in_repo = []
        for wt_path in git_wt_paths:
            candidate = Path(wt_path)
            if (str(candidate).startswith(
                    str(state_dir / "code" / "worktrees")) or
                    ".agent-office/children" in str(candidate)):
                referenced = any(
                    str(Path(str(run.get("worktree") or "")).expanduser().resolve())
                    == wt_path
                    for run in (code_parsed or {}).get("runs", {}).values()
                    if run.get("worktree")
                )
                if not referenced:
                    orphan_in_repo.append(wt_path)
        if orphan_in_repo:
            git_warnings.append(
                "%s 发现 %d 个未登记的 AO worktree" % (
                    path, len(orphan_in_repo)))
        git_results.append({
            "id": entry["id"],
            "path": str(path),
            "repoTop": repo_top,
            "valid": True,
            "branch": branch,
            "remotes": remotes,
            "worktreeCount": len(git_worktrees),
            "stateRunCount": len(entry["runs"]),
            "duplicateBranches": duplicate_git_branches,
            "stateWorktreesMissingInGit": sorted(
                set(state_missing_in_git))[:50],
            "aoOrphans": sorted(set(orphan_in_repo))[:50],
        })
    if skip_git:
        git_check = _check(
            "sources.git", "skip",
            "已按 --skip-git 跳过 Git 远程/分支/worktree 探测",
            {"workspaces": git_results})
    elif any(not item.get("skipped") for item in git_results):
        if git_issues:
            git_status = "error"
            git_summary = "%d 个 workspace Git 检查错误" % len(git_issues)
        elif git_warnings:
            git_status = "warn"
            git_summary = "%d 个 Git 数据源提示" % len(git_warnings)
        else:
            git_status = "ok"
            git_summary = "%d 个 Git workspace 检查正常" % len(git_results)
        git_details = {"workspaces": git_results}
        if git_issues:
            git_details["issues"] = _limit_issues(git_issues)
        if git_warnings:
            git_details["warnings"] = _limit_issues(git_warnings)
        git_check = _check(
            "sources.git", git_status, git_summary, git_details)
    else:
        git_check = _check(
            "sources.git", "skip",
            "仅有 folder workspace，跳过了 Git 检查",
            {"workspaces": git_results})
    if workspace_issues:
        ws_status = "error"
        ws_summary = "%d 个 workspace 路径错误" % len(workspace_issues)
    elif workspace_warnings:
        ws_status = "warn"
        ws_summary = "%d 个 workspace 路径告警" % len(workspace_warnings)
    else:
        ws_status = "ok"
        ws_summary = "%d 个 workspace 路径存在且为目录" % len(entries)
    ws_details = {"workspaces": workspace_results}
    if workspace_issues:
        ws_details["issues"] = _limit_issues(workspace_issues)
    if workspace_warnings:
        ws_details["warnings"] = _limit_issues(workspace_warnings)
    return (
        _check("sources.workspaces", ws_status, ws_summary, ws_details),
        git_check,
    )


def _provider_endpoints(provider_info):
    endpoints = []
    seen = set()
    entries = provider_info.get("entries") or {}
    if not isinstance(entries, dict):
        return endpoints
    for provider_id, cfg in entries.items():
        if not isinstance(cfg, dict):
            continue
        raw = cfg.get("baseUrl")
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            parsed = urlsplit(raw.strip())
            if parsed.scheme not in ("http", "https") or not parsed.hostname:
                continue
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
        except ValueError:
            continue
        endpoint = _url_host_summary(raw)
        key = (parsed.scheme, parsed.hostname.lower(), port)
        if key in seen:
            continue
        seen.add(key)
        endpoints.append({
            "providerId": _text(provider_id, 80),
            "endpoint": endpoint,
            "scheme": parsed.scheme,
            "host": parsed.hostname,
            "port": port,
        })
    return endpoints


def _network_check(provider_info, check_network):
    if not check_network:
        return _check(
            "sources.network", "skip",
            "未启用 --check-network（默认关闭）")
    endpoints = _provider_endpoints(provider_info)
    if not endpoints:
        return _check(
            "sources.network", "skip",
            "没有可探测的 provider http(s) 端点")
    results = []
    failures = []
    for item in endpoints:
        started = time.monotonic()
        try:
            connection = socket.create_connection(
                (item["host"], item["port"]),
                timeout=NETWORK_TIMEOUT_SECONDS,
            )
            connection.close()
            ok = True
            error = ""
        except OSError as exc:
            ok = False
            error = type(exc).__name__
            failures.append(item["endpoint"])
        results.append({
            "providerId": item["providerId"],
            "endpoint": item["endpoint"],
            "ok": ok,
            "latencyMs": int((time.monotonic() - started) * 1000),
            **({"error": error} if error else {}),
        })
    status = "warn" if failures else "ok"
    summary = (
        "%d/%d 个端点 TCP 可达（未发送密钥或 HTTP 请求）" % (
            len(results) - len(failures), len(results))
        if not failures else
        "%d/%d 个端点 TCP 可达，%d 个不可达" % (
            len(results) - len(failures), len(results), len(failures)))
    details = {"endpoints": results}
    if failures:
        details["failures"] = failures
    return _check("sources.network", status, summary, details)


def _bridge_health_check(bridge_url, timeout=BRIDGE_TIMEOUT_SECONDS):
    raw_url = str(bridge_url or "").strip()
    try:
        parsed = urlsplit(raw_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return _check(
                "sources.bridge.health", "error",
                "bridge URL 必须是有效的 http(s) URL")
        if parsed.username or parsed.password:
            return _check(
                "sources.bridge.health", "error",
                "bridge URL 不得包含 userinfo")
        # Force port validation before constructing the request.
        parsed.port
        safe_endpoint = _url_host_summary(raw_url)
        if not safe_endpoint:
            return _check(
                "sources.bridge.health", "error",
                "bridge URL 主机或端口非法")
    except ValueError:
        return _check(
            "sources.bridge.health", "error", "bridge URL 无法解析")
    health_url = parsed._replace(
        path=(parsed.path.rstrip("/") + "/health"),
        query="",
        fragment="",
    ).geturl()
    headers = {
        "Accept": "application/json",
        "User-Agent": "AgentOfficeHealthCheck/1",
    }
    token = str(os.environ.get("AGENT_OFFICE_SESSION_TOKEN") or "").strip()
    if token:
        headers["X-Agent-Office-Session"] = token
    request = urllib.request.Request(health_url, headers=headers, method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=min(timeout, 3.0)) as response:
            status = getattr(response, "status", 200)
            body = response.read(256 * 1024 + 1)
        if status != 200:
            return _check(
                "sources.bridge.health", "error",
                "GET /health 返回 HTTP %s" % status,
                {"endpoint": safe_endpoint})
        if len(body) > 256 * 1024:
            return _check(
                "sources.bridge.health", "error",
                "/health 响应超过安全读取上限",
                {"endpoint": safe_endpoint})
        payload = json.loads(body.decode("utf-8"))
        if not isinstance(payload, dict):
            return _check(
                "sources.bridge.health", "error",
                "/health 响应必须是 JSON 对象",
                {"endpoint": safe_endpoint})
        ok = payload.get("ok") is True
        version = payload.get("version")
        version_text = version.strip() if isinstance(version, str) else ""
        if not ok or not version_text:
            return _check(
                "sources.bridge.health", "error",
                "/health 未同时返回 ok=true 与有效 version",
                {"endpoint": safe_endpoint})
        state_error = _text(payload.get("stateError"), 300)
        if state_error:
            return _check(
                "sources.bridge.health", "warn",
                "bridge 在线但报告 stateError（已脱敏）",
                {"endpoint": safe_endpoint, "version": version_text})
        return _check(
            "sources.bridge.health", "ok",
            "bridge /health 正常，version=%s" % version_text,
            {"endpoint": safe_endpoint, "version": version_text})
    except urllib.error.HTTPError as exc:
        return _check(
            "sources.bridge.health", "error",
            "GET /health 返回 HTTP %s" % exc.code,
            {"endpoint": safe_endpoint})
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return _check(
            "sources.bridge.health", "error",
            "无法连接 bridge /health：%s" % type(exc).__name__,
            {"endpoint": safe_endpoint})
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        return _check(
            "sources.bridge.health", "error",
            "/health 响应不是有效 JSON：%s" % type(exc).__name__,
            {"endpoint": safe_endpoint})


def verify_bridge_health(bridge_url, timeout=BRIDGE_TIMEOUT_SECONDS):
    """Public bridge check helper used by the CLI."""
    return _bridge_health_check(bridge_url, timeout=timeout)


def _make_report_data_checks(state_dir, home_dir):
    checks = []
    # State directory.
    if not state_dir.exists():
        checks.append(_check(
            "data.state-dir", "warn",
            "state_dir 不存在：%s" % state_dir))
    elif not state_dir.is_dir():
        checks.append(_check(
            "data.state-dir", "error",
            "state_dir 不是目录：%s" % state_dir))
    else:
        state_mode = _safe_mode(state_dir)
        permission_note = ""
        status = "ok"
        if state_mode is not None and state_mode & 0o077:
            status = "warn"
            permission_note = "；目录权限 %s，建议 0700" % _mode_text(state_mode)
        checks.append(_check(
            "data.state-dir", status,
            "state_dir 可读取：" + str(state_dir) + permission_note,
            {"path": str(state_dir), "mode": _mode_text(state_mode)}))

    # Parse code-workspaces first so orchestration's dispatch.codeRunId
    # references can be checked against the actual code runs.
    code_path = state_dir / "code-workspaces.json"
    code_status, code_raw, code_error = _load_json_file(code_path)
    code_parsed = None
    code_checks = []
    if code_status == "missing":
        code_checks.append(_check(
            "data.code-workspaces.file", "skip",
            "未发现 code-workspaces.json（跳过，不视为错误）"))
        code_checks.append(_check(
            "data.code-workspaces.integrity", "skip",
            "状态文件不存在，跳过"))
        code_checks.append(_check(
            "data.code-workspaces.processes", "skip",
            "状态文件不存在，跳过"))
        code_checks.append(_check(
            "data.code-workspaces.worktrees", "skip",
            "状态文件不存在，跳过"))
    elif code_status == "error":
        code_checks.append(_check(
            "data.code-workspaces.file", "error", code_error,
            {"path": str(code_path)}))
        for check_id in (
                "data.code-workspaces.integrity",
                "data.code-workspaces.processes",
                "data.code-workspaces.worktrees"):
            code_checks.append(_check(
                check_id, "skip", "状态文件无法解析，跳过"))
    else:
        code_checks.append(_check(
            "data.code-workspaces.file", "ok",
            "code-workspaces.json JSON 可解析",
            {"path": str(code_path)}))
        try:
            code_result = _validate_code_structure(code_raw, state_dir)
            code_parsed = code_result["parsed"]
            code_checks.append(code_result["structure"])
            code_checks.append(_validate_code_processes(code_parsed))
            code_checks.append(_validate_code_worktrees(state_dir, code_parsed))
        except Exception as exc:
            code_parsed = None
            code_checks.append(_check(
                "data.code-workspaces.integrity", "error",
                "code-workspace 校验异常：%s" % type(exc).__name__))
            code_checks.append(_check(
                "data.code-workspaces.processes", "skip",
                "因校验异常跳过"))
            code_checks.append(_check(
                "data.code-workspaces.worktrees", "skip",
                "因校验异常跳过"))

    orchestration_path = state_dir / "orchestration.json"
    orch_status, orch_raw, orch_error = _load_json_file(orchestration_path)
    if orch_status == "missing":
        for check_id, summary in (
                ("data.orchestration.file",
                 "未发现 orchestration.json（跳过，不视为错误）"),
                ("data.orchestration.ids", "状态文件不存在，跳过"),
                ("data.orchestration.references", "状态文件不存在，跳过"),
                ("data.orchestration.statuses", "状态文件不存在，跳过"),
                ("data.orchestration.timestamps", "状态文件不存在，跳过"),
                ("data.orchestration.coordinator", "状态文件不存在，跳过"),
                ("data.orchestration.activity", "状态文件不存在，跳过")):
            checks.append(_check(check_id, "skip", summary))
    elif orch_status == "error":
        checks.append(_check(
            "data.orchestration.file", "error", orch_error,
            {"path": str(orchestration_path)}))
        for check_id in (
                "data.orchestration.ids", "data.orchestration.references",
                "data.orchestration.statuses", "data.orchestration.timestamps",
                "data.orchestration.coordinator",
                "data.orchestration.activity"):
            checks.append(_check(check_id, "skip", "状态文件无法解析，跳过"))
    else:
        checks.append(_check(
            "data.orchestration.file", "ok",
            "orchestration.json JSON 可解析",
            {"path": str(orchestration_path)}))
        try:
            orch_checks = _validate_orchestration(orch_raw, code_parsed)
        except Exception as exc:
            orch_checks = {
                "id": _check(
                    "data.orchestration.ids", "error",
                    "orchestration 校验异常：%s" % type(exc).__name__),
                "ref": _check(
                    "data.orchestration.references", "skip",
                    "因校验异常跳过"),
                "status": _check(
                    "data.orchestration.statuses", "skip",
                    "因校验异常跳过"),
                "timestamps": _check(
                    "data.orchestration.timestamps", "skip",
                    "因校验异常跳过"),
                "coordinator": _check(
                    "data.orchestration.coordinator", "skip",
                    "因校验异常跳过"),
                "activity": _check(
                    "data.orchestration.activity", "skip",
                    "因校验异常跳过"),
            }
        for key in ("id", "ref", "status", "timestamps",
                    "coordinator", "activity"):
            checks.append(orch_checks[key])
    checks.extend(code_checks)
    checks.append(_sqlite_integrity_check(state_dir))
    checks.append(_bridge_state_check(state_dir))
    checks.append(_remote_hosts_check(state_dir))
    checks.append(_evidence_check(state_dir))

    # Secrets and backups. Provider values are collected before scanning and
    # never placed in any check details.
    provider_path, searched = _resolve_providers_path(state_dir, home_dir)
    provider_status, provider_raw, _ = _load_json_file(provider_path)
    provider_entries = {}
    if provider_status == "ok" and isinstance(provider_raw, dict):
        provider_entries, _ = _provider_entries(provider_raw)
    secrets, excluded = _collect_leak_secrets(
        state_dir, home_dir, provider_entries, provider_path)
    scan = _scan_state_for_secrets(state_dir, secrets, excluded)
    checks.append(_check(
        "data.secrets.leak-scan", scan["status"], scan["summary"],
        {key: value for key, value in scan.items()
         if key not in ("status", "summary")}))
    checks.append(_secret_permissions_check(state_dir))
    checks.append(_backup_check(state_dir))
    return checks, code_parsed


def _collect_report_with_options_impl(
        state_dir, home=None, check_network=False, workspace_root=None,
        skip_git=False, bridge_url=None):
    """Extended collector used by the CLI; see collect_report for stability."""
    try:
        state_path = Path(str(state_dir)).expanduser()
    except Exception:
        state_path = Path(str(state_dir or ""))
    try:
        home_path = (
            Path(str(home)).expanduser() if home is not None else Path.home())
    except Exception:
        home_path = None
    report = {
        "generatedAt": _now_iso(),
        "version": REPORT_VERSION,
        "overall": "ok",
        "data": {"status": "ok", "checks": [], "counts": {}, "summary": ""},
        "sources": {"status": "ok", "checks": [], "counts": {}, "summary": ""},
    }
    try:
        data_checks, code_parsed = _make_report_data_checks(
            state_path, home_path)
        report["data"]["checks"] = data_checks
    except Exception as exc:
        code_parsed = None
        report["data"]["checks"] = [_check(
            "data.internal", "error",
            "数据验证内部异常：%s" % type(exc).__name__)]

    providers_path, searched_paths = _resolve_providers_path(
        state_path, home_path)
    provider_info = _inspect_providers(providers_path, searched_paths)
    provider_checks = _validate_providers(provider_info)
    source_checks = list(provider_checks)
    try:
        source_checks.append(_local_agents_check())
    except Exception as exc:
        source_checks.append(_check(
            "sources.local-agents", "warn",
            "本机 Agent 探测异常：%s" % type(exc).__name__))
    try:
        ws_check, git_check = _workspace_sources_check(
            code_parsed, workspace_root, state_path, bool(skip_git))
        source_checks.extend([ws_check, git_check])
    except Exception as exc:
        source_checks.append(_check(
            "sources.workspaces", "warn",
            "工作区检查异常：%s" % type(exc).__name__))
        source_checks.append(_check(
            "sources.git", "skip", "因工作区检查异常跳过"))
    try:
        source_checks.append(_network_check(provider_info, bool(check_network)))
    except Exception as exc:
        source_checks.append(_check(
            "sources.network", "warn",
            "网络探测异常：%s" % type(exc).__name__))
    if bridge_url:
        try:
            source_checks.append(_bridge_health_check(bridge_url))
        except Exception as exc:
            source_checks.append(_check(
                "sources.bridge.health", "error",
                "bridge 检查异常：%s" % type(exc).__name__))
    report["sources"]["checks"] = source_checks

    # Collect every possible secret once more for final defense-in-depth
    # scrubbing, including keys from the selected provider file.
    secrets = set()
    if provider_info.get("raw") is not None:
        _collect_secret_strings(
            provider_info.get("raw"), secrets, in_providers=True)
    token_file = state_path / "browser-session.token"
    try:
        token = token_file.read_text(
            encoding="utf-8", errors="ignore").strip()
        if token:
            secrets.add(token)
    except OSError:
        pass
    for env_name in ("AGENT_OFFICE_SESSION_TOKEN", "BRIDGE_TOKEN"):
        value = str(os.environ.get(env_name) or "").strip()
        if value:
            secrets.add(value)
    secrets = {item for item in secrets if len(item) >= 4}
    report = _scrub_report(report, secrets)
    return _finalize_report(report)


def collect_report_with_options(
        state_dir, home=None, check_network=False, workspace_root=None,
        skip_git=False, bridge_url=None):
    """CLI-oriented collector; unexpected failures still return a report."""
    try:
        return _collect_report_with_options_impl(
            state_dir,
            home=home,
            check_network=check_network,
            workspace_root=workspace_root,
            skip_git=skip_git,
            bridge_url=bridge_url,
        )
    except Exception as exc:
        return make_error_report(
            "验证内部异常：%s" % type(exc).__name__)


def collect_report(state_dir, home=None, check_network=False,
                   workspace_root=None):
    """Collect a read-only health report for an Agent Office state directory."""
    return collect_report_with_options(
        state_dir, home=home, check_network=check_network,
        workspace_root=workspace_root)


def make_error_report(message):
    """Build a minimal, secret-safe report for CLI-level failures."""
    safe_message = _scrub_text(str(message or "unknown error"))
    report = {
        "generatedAt": _now_iso(),
        "version": REPORT_VERSION,
        "overall": "error",
        "data": {
            "status": "error",
            "checks": [_check(
                "cli.error", "error", safe_message[:1000])],
            "counts": {},
            "summary": "",
        },
        "sources": {
            "status": "ok",
            "checks": [],
            "counts": {},
            "summary": "",
        },
    }
    return _finalize_report(report)


def exit_code_for_report(report, strict=False):
    """Return 2 on errors, 1 for warnings in strict mode, otherwise 0."""
    overall = (report or {}).get("overall")
    if overall == "error":
        return 2
    if overall == "warn" and strict:
        return 1
    return 0


def render_human(report):
    """Render a concise Chinese summary with every check id/status/summary."""
    report = report if isinstance(report, dict) else {}
    overall = report.get("overall") or "error"
    overall_text = {
        "ok": "通过",
        "warn": "有告警",
        "error": "有错误",
    }.get(overall, str(overall))
    lines = [
        "Agent Office 数据与数据源验证",
        "生成时间：%s" % (report.get("generatedAt") or "-"),
        "总体结论：%s（%s）" % (overall, overall_text),
    ]
    for section_key, section_title in (
            ("data", "数据验证"), ("sources", "数据源验证")):
        section = report.get(section_key)
        section = section if isinstance(section, dict) else {}
        counts = section.get("counts")
        counts = counts if isinstance(counts, dict) else {}
        status = section.get("status") or "error"
        lines.append("")
        lines.append("%s [%s]  %s" % (
            section_title, status,
            section.get("summary") or
            "共 %s 项" % counts.get("total", 0)))
        checks = section.get("checks")
        if not isinstance(checks, list):
            checks = []
        for check in checks:
            if not isinstance(check, dict):
                continue
            check_status = check.get("status") or "error"
            summary = _scrub_text(check.get("summary") or "")
            lines.append("  [%s] %-38s %s" % (
                check_status, check.get("id") or "-", summary))
    return "\n".join(lines) + "\n"


__all__ = [
    "REPORT_VERSION",
    "browser_report",
    "collect_report",
    "collect_report_with_options",
    "exit_code_for_report",
    "make_error_report",
    "render_human",
    "verify_bridge_health",
]
