#!/usr/bin/env python3
"""PR 看护：轮询 GitHub PR 状态并向协调者投递去重后的修复提醒。

本模块只使用 Python 3.9 标准库。它不保存评论正文、检查日志或 gh 原始输出，
也不执行 push/merge；所有提醒均通过 orchestration 的持久队列发送。
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import hmac
import json
import os
import queue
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
WEBHOOK_SECRETS_FILENAME = "pr-watch-webhook-secrets.json"
WEBHOOK_SECRET_FILENAME = "pr-watch-webhook.secret"
HISTORY_LIMIT = 20
ERROR_TEXT_LIMIT = 300
MAX_PR_URL_LENGTH = 500
MAX_BRANCH_LENGTH = 200
MAX_CHECK_NAME_LENGTH = 120
MAX_FAILING_CHECKS = 40
MAX_GH_STDOUT_BYTES = 2 * 1024 * 1024
MAX_GH_STDERR_BYTES = 16 * 1024
MAX_WEBHOOK_BODY_BYTES = 256 * 1024
MAX_WEBHOOK_SECRET_LENGTH = 256
MIN_WEBHOOK_SECRET_LENGTH = 16
GH_TIMEOUT_SECONDS = 30
DEFAULT_POLL_INTERVAL = 120.0
MIN_POLL_INTERVAL = 1.0
MAX_POLL_INTERVAL = 3600.0
DEFAULT_BACKOFF_SECONDS = 5.0
MIN_BACKOFF_SECONDS = 1.0
MAX_BACKOFF_SECONDS = 3600.0
DEFAULT_MAX_BACKOFF_SECONDS = 300.0
DEFAULT_BACKOFF_MULTIPLIER = 2.0
MAX_BACKOFF_MULTIPLIER = 10.0
AUTOPOLL_DISABLED_VALUES = {"0", "false", "off"}
WEBHOOK_EVENTS = (
    "pull_request", "check_run", "check_suite", "issue_comment",
    "pull_request_review", "pull_request_review_comment", "status",
    "workflow_run",
)

WATCH_ID_RE = re.compile(r"^pw-[0-9a-f]{6,64}$")
RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$")
PR_URL_PATH_RE = re.compile(
    r"^/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/([1-9][0-9]{0,11})$")
PR_URL_HOST_RE = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]+")
HTML_TAG_RE = re.compile(r"<[^>]*>")
WHITESPACE_RE = re.compile(r"\s+")
SAFE_EVENT_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
REPO_FULL_NAME_RE = re.compile(
    r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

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


def _iso_from_timestamp(value):
    try:
        stamp = float(value)
    except (TypeError, ValueError):
        stamp = time.time()
    return datetime.datetime.fromtimestamp(
        stamp, tz=datetime.timezone.utc).replace(
            microsecond=0).isoformat().replace("+00:00", "Z")


def _parse_iso_timestamp(value):
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.timestamp()


def _env_bool(name, default):
    raw = str(os.environ.get(name) or "").strip().lower()
    if not raw:
        return bool(default)
    return raw not in AUTOPOLL_DISABLED_VALUES


def _env_float(name, default, minimum, maximum):
    raw = str(os.environ.get(name) or "").strip()
    if not raw:
        return float(default)
    try:
        value = float(raw)
    except ValueError:
        return float(default)
    return max(float(minimum), min(float(maximum), value))


def _stored_policy(raw):
    policy = {
        "failureImmediate": True,
        "periodicSeconds": DEFAULT_POLL_INTERVAL,
        "recoveryReset": True,
        "backoffSeconds": DEFAULT_BACKOFF_SECONDS,
        "backoffMultiplier": DEFAULT_BACKOFF_MULTIPLIER,
        "maxBackoffSeconds": DEFAULT_MAX_BACKOFF_SECONDS,
    }
    if not isinstance(raw, dict):
        return policy
    for key in ("failureImmediate", "recoveryReset"):
        if isinstance(raw.get(key), bool):
            policy[key] = raw[key]
    numeric = (
        ("periodicSeconds", 0.0, MAX_POLL_INTERVAL),
        ("backoffSeconds", MIN_BACKOFF_SECONDS, MAX_BACKOFF_SECONDS),
        ("backoffMultiplier", 1.0, MAX_BACKOFF_MULTIPLIER),
        ("maxBackoffSeconds", MIN_BACKOFF_SECONDS, MAX_BACKOFF_SECONDS),
    )
    for key, minimum, maximum in numeric:
        value = raw.get(key)
        if isinstance(value, bool) or value is None:
            continue
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            continue
        if parsed == parsed:
            policy[key] = max(minimum, min(maximum, parsed))
    if policy["maxBackoffSeconds"] < policy["backoffSeconds"]:
        policy["maxBackoffSeconds"] = policy["backoffSeconds"]
    return policy


def _validate_policy_update(raw, fallback, require_one=True):
    if raw is None:
        return dict(fallback)
    if not isinstance(raw, dict):
        raise PrWatchError(
            "recheckPolicy must be an object", "bad_recheck_policy", 400)
    policy = _stored_policy(fallback)
    recognized = False
    for key in ("failureImmediate", "recoveryReset"):
        if key in raw:
            recognized = True
            if not isinstance(raw.get(key), bool):
                raise PrWatchError(
                    key + " must be a boolean",
                    "bad_recheck_policy", 400)
            policy[key] = raw[key]
    numeric = (
        ("periodicSeconds", 0.0, MAX_POLL_INTERVAL),
        ("backoffSeconds", MIN_BACKOFF_SECONDS, MAX_BACKOFF_SECONDS),
        ("backoffMultiplier", 1.0, MAX_BACKOFF_MULTIPLIER),
        ("maxBackoffSeconds", MIN_BACKOFF_SECONDS, MAX_BACKOFF_SECONDS),
    )
    for key, minimum, maximum in numeric:
        if key not in raw:
            continue
        recognized = True
        value = raw.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise PrWatchError(
                key + " must be a number", "bad_recheck_policy", 400)
        parsed = float(value)
        if parsed != parsed or parsed < minimum or parsed > maximum:
            raise PrWatchError(
                "%s must be between %s and %s" % (key, minimum, maximum),
                "bad_recheck_policy", 400)
        policy[key] = parsed
    if policy["maxBackoffSeconds"] < policy["backoffSeconds"]:
        raise PrWatchError(
            "maxBackoffSeconds must be at least backoffSeconds",
            "bad_recheck_policy", 400)
    if require_one and not recognized:
        raise PrWatchError(
            "recheckPolicy must include at least one setting",
            "bad_recheck_policy", 400)
    return policy


def _safe_event_word(value, limit=80):
    text = str(value or "").strip().lower()
    if not text or not SAFE_EVENT_RE.fullmatch(text):
        return ""
    return text[:limit]


def _valid_webhook_secret(value):
    if not isinstance(value, str):
        return ""
    secret = value.strip()
    if (len(secret) < MIN_WEBHOOK_SECRET_LENGTH or
            len(secret) > MAX_WEBHOOK_SECRET_LENGTH or
            CONTROL_RE.search(secret)):
        return ""
    return secret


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


def _new_watch(watch_id, run_id, code_run_id, pr_url, branch, now,
               policy=None):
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
        "recheckPolicy": _stored_policy(policy),
        "nextCheckAt": now,
        "consecutiveFailures": 0,
        "actionBackoffLevel": 0,
        "lastWebhookAt": "",
        "lastWebhookEvent": "",
        "lastWebhookAction": "",
        "lastWebhookSignal": "",
        "lastWebhookStatus": "",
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
    created_at = redact_text(raw.get("createdAt"), 80)
    has_next_check = (
        "nextCheckAt" in raw and raw.get("nextCheckAt") is not None)
    next_check_at = redact_text(raw.get("nextCheckAt"), 80)
    if not has_next_check:
        # 旧状态没有调度字段时沿用 createdAt，视为已到期。
        next_check_at = created_at
    return {
        "id": watch_id,
        "runId": run_id,
        "codeRunId": code_run_id,
        "prUrl": pr_url,
        "branch": _clean_branch(raw.get("branch")),
        "enabled": _normalize_bool(raw.get("enabled"), True),
        "createdAt": created_at,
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
        "recheckPolicy": (
            _stored_policy(raw.get("recheckPolicy"))
            if isinstance(raw.get("recheckPolicy"), dict) else {}),
        "nextCheckAt": next_check_at,
        "consecutiveFailures": _normalize_nonnegative_int(
            raw.get("consecutiveFailures")),
        "actionBackoffLevel": _normalize_nonnegative_int(
            raw.get("actionBackoffLevel")),
        "lastWebhookAt": redact_text(raw.get("lastWebhookAt"), 80),
        "lastWebhookEvent": _safe_event_word(raw.get("lastWebhookEvent")),
        "lastWebhookAction": _safe_event_word(raw.get("lastWebhookAction")),
        "lastWebhookSignal": _safe_event_word(raw.get("lastWebhookSignal")),
        "lastWebhookStatus": _safe_event_word(raw.get("lastWebhookStatus")),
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
                 wake_coordinator=None, secret_values=None, clock=None,
                 default_interval=None, webhook_observer=None,
                 action_observer=None):
        self.state_dir = Path(state_dir).expanduser().resolve()
        self.file = self.state_dir / STATE_FILENAME
        self.global_webhook_secret_file = (
            self.state_dir / WEBHOOK_SECRET_FILENAME)
        self.webhook_secrets_file = (
            self.state_dir / WEBHOOK_SECRETS_FILENAME)
        self.orchestration = orchestration
        self.code_workspaces = code_workspaces
        self.wake_coordinator = wake_coordinator
        self.secret_values = secret_values
        self.webhook_observer = (
            webhook_observer if callable(webhook_observer) else None)
        self.action_observer = (
            action_observer if callable(action_observer) else None)
        self._clock = clock if callable(clock) else time.time
        self._runtime_interval = (
            float(default_interval)
            if default_interval is not None else None)
        self.lock = threading.RLock()
        self._save_version = 0
        self._webhook_secret_version = 0
        self._check_locks = {}
        self._check_locks_guard = threading.Lock()
        self._autopoll_lock = threading.Lock()
        self._autopoll_stop = None
        self._autopoll_thread = None
        self._autopoll_wake = threading.Event()
        self._webhook_queue = queue.Queue(maxsize=512)
        self._webhook_worker_lock = threading.Lock()
        self._webhook_stop = threading.Event()
        self._webhook_thread = None
        self.data = self._load()
        self.webhook_secrets = self._load_webhook_secrets()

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

    def _load_webhook_secrets(self):
        if not self.webhook_secrets_file.exists():
            return {}
        try:
            os.chmod(self.webhook_secrets_file, 0o600)
        except OSError:
            pass
        try:
            raw = json.loads(
                self.webhook_secrets_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(raw, dict):
            return {}
        rows = raw.get("secrets")
        if not isinstance(rows, dict):
            return {}
        out = {}
        for watch_id, secret in rows.items():
            clean = _valid_webhook_secret(secret)
            if WATCH_ID_RE.fullmatch(str(watch_id or "")) and clean:
                out[str(watch_id)] = clean
        return out

    def _save_webhook_secrets(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._webhook_secret_version += 1
            version = self._webhook_secret_version
            payload = json.dumps({
                "version": 1,
                "secrets": self.webhook_secrets,
            }, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir),
            prefix=".pr-watch-webhook-secrets-",
            suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            with self.lock:
                if version != self._webhook_secret_version:
                    try:
                        os.unlink(tmp_name)
                    except OSError:
                        pass
                    return
                os.replace(tmp_name, self.webhook_secrets_file)
            try:
                os.chmod(self.webhook_secrets_file, 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def _global_webhook_secret(self):
        env_secret = _valid_webhook_secret(
            os.environ.get("AO_PR_WATCH_WEBHOOK_SECRET"))
        if env_secret:
            return env_secret
        try:
            if not self.global_webhook_secret_file.exists():
                return ""
            try:
                os.chmod(self.global_webhook_secret_file, 0o600)
            except OSError:
                pass
            with self.global_webhook_secret_file.open(
                    "r", encoding="utf-8") as handle:
                value = handle.read(4096).splitlines()
            return _valid_webhook_secret(value[0] if value else "")
        except OSError:
            return ""

    def _webhook_status(self, watch):
        watch_id = str(watch.get("id") or "")
        has_watch = bool(self.webhook_secrets.get(watch_id))
        has_global = bool(self._global_webhook_secret())
        configured = has_watch or has_global
        endpoint = ""
        if has_watch:
            endpoint = "/pr-watches/webhook/" + watch_id
        elif has_global:
            endpoint = "/pr-watches/webhook"
        return {
            "configured": configured,
            "hasWatchSecret": has_watch,
            "hasGlobalSecret": has_global,
            "endpoint": endpoint,
            "watchEndpoint": "/pr-watches/webhook/" + watch_id,
            "globalEndpoint": "/pr-watches/webhook",
            "authMethods": ["hmac-sha256", "token"] if configured else [],
            "events": list(WEBHOOK_EVENTS),
        }

    def _now_timestamp(self):
        return float(self._clock())

    def _now_iso(self, timestamp=None):
        return _iso_from_timestamp(
            self._now_timestamp() if timestamp is None else timestamp)

    def _default_policy(self):
        periodic = None
        if self._runtime_interval is not None:
            periodic = self._runtime_interval
        if periodic is None:
            raw = str(os.environ.get(
                "AO_PR_WATCH_RECHECK_INTERVAL") or "").strip()
            if not raw:
                raw = str(os.environ.get(
                    "AO_PR_WATCH_INTERVAL") or "").strip()
            if raw:
                try:
                    periodic = float(raw)
                except ValueError:
                    periodic = None
        if periodic is None:
            periodic = DEFAULT_POLL_INTERVAL
        return {
            "failureImmediate": _env_bool(
                "AO_PR_WATCH_FAILURE_IMMEDIATE", True),
            "periodicSeconds": max(
                0.0, min(MAX_POLL_INTERVAL, float(periodic))),
            "recoveryReset": _env_bool(
                "AO_PR_WATCH_RECOVERY_RESET", True),
            "backoffSeconds": _env_float(
                "AO_PR_WATCH_BACKOFF_SECONDS",
                DEFAULT_BACKOFF_SECONDS,
                MIN_BACKOFF_SECONDS,
                MAX_BACKOFF_SECONDS),
            "backoffMultiplier": _env_float(
                "AO_PR_WATCH_BACKOFF_MULTIPLIER",
                DEFAULT_BACKOFF_MULTIPLIER,
                1.0,
                MAX_BACKOFF_MULTIPLIER),
            "maxBackoffSeconds": _env_float(
                "AO_PR_WATCH_MAX_BACKOFF_SECONDS",
                DEFAULT_MAX_BACKOFF_SECONDS,
                MIN_BACKOFF_SECONDS,
                MAX_BACKOFF_SECONDS),
        }

    def _effective_policy(self, watch):
        policy = _stored_policy(watch.get("recheckPolicy"))
        if not watch.get("recheckPolicy"):
            return self._default_policy()
        defaults = self._default_policy()
        for key, value in defaults.items():
            if key not in (watch.get("recheckPolicy") or {}):
                policy[key] = value
        if policy["maxBackoffSeconds"] < policy["backoffSeconds"]:
            policy["maxBackoffSeconds"] = policy["backoffSeconds"]
        return policy

    @staticmethod
    def _backoff_delay(policy, level):
        failures = max(1, int(level or 1))
        base = float(policy.get("backoffSeconds") or
                     DEFAULT_BACKOFF_SECONDS)
        multiplier = float(policy.get("backoffMultiplier") or
                           DEFAULT_BACKOFF_MULTIPLIER)
        maximum = float(policy.get("maxBackoffSeconds") or
                        DEFAULT_MAX_BACKOFF_SECONDS)
        delay = min(maximum, base * (multiplier ** (failures - 1)))
        periodic = float(policy.get("periodicSeconds") or 0.0)
        if periodic > 0:
            delay = min(delay, periodic)
        return max(0.05, delay)

    def _schedule_after_check_locked(self, watch, now_timestamp, outcome,
                                     changed_fingerprint=False):
        policy = self._effective_policy(watch)
        periodic = float(policy.get("periodicSeconds") or 0.0)
        if outcome == "failure":
            level = int(watch.get("consecutiveFailures") or 0) + 1
            watch["consecutiveFailures"] = level
            watch["actionBackoffLevel"] = 0
            delay = self._backoff_delay(policy, level)
            watch["nextCheckAt"] = self._now_iso(
                float(now_timestamp) + delay)
            return
        if outcome == "action":
            watch["consecutiveFailures"] = 0
            if changed_fingerprint:
                level = 1
            else:
                level = max(
                    1, int(watch.get("actionBackoffLevel") or 0) + 1)
            watch["actionBackoffLevel"] = level
            delay = self._backoff_delay(policy, level)
            watch["nextCheckAt"] = self._now_iso(
                float(now_timestamp) + delay)
            return
        watch["consecutiveFailures"] = 0
        watch["actionBackoffLevel"] = 0
        watch["nextCheckAt"] = (
            self._now_iso(float(now_timestamp) + periodic)
            if periodic > 0 else "")

    def _notify_background(self):
        if self._autopoll_thread and self._autopoll_thread.is_alive():
            self._autopoll_wake.set()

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
        out = copy.deepcopy(watch)
        out["recheckPolicy"] = self._effective_policy(watch)
        with self.lock:
            out["webhook"] = self._webhook_status(out)
        return out

    def create_watch(self, body):
        body = body if isinstance(body, dict) else {}
        run_id = _validate_run_id(body.get("runId"), "runId")
        policy = self._default_policy()
        if "recheckPolicy" in body:
            policy = _validate_policy_update(
                body.get("recheckPolicy"), policy, require_one=False)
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
            now = self._now_iso()
            watch = _new_watch(
                "pw-" + secrets.token_hex(6),
                run_id,
                code_run_id,
                pr_url,
                branch,
                now,
                policy=policy,
            )
            self.data["watches"].append(watch)
            self._save()
            self._notify_background()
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
                watch["updatedAt"] = self._now_iso()
                if enabled:
                    watch["nextCheckAt"] = watch["updatedAt"]
                self._save()
                if enabled:
                    self._notify_background()
            return self.public_watch(watch)

    def delete_watch(self, watch_id):
        removed = False
        with self.lock:
            for index, watch in enumerate(self.data["watches"]):
                if watch.get("id") == watch_id:
                    self.data["watches"].pop(index)
                    self._save()
                    removed = True
                    break
        if not removed:
            raise PrWatchError("watch not found", "not_found", 404)
        if watch_id in self.webhook_secrets:
            self.webhook_secrets.pop(watch_id, None)
            try:
                self._save_webhook_secrets()
            except Exception:
                pass

    def get_webhook_status(self, watch_id):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            return self._webhook_status(watch)

    def set_webhook_secret(self, watch_id, body):
        body = body if isinstance(body, dict) else {}
        secret = _valid_webhook_secret(body.get("secret"))
        if not secret:
            raise PrWatchError(
                "webhook secret must be %d..%d printable characters" % (
                    MIN_WEBHOOK_SECRET_LENGTH,
                    MAX_WEBHOOK_SECRET_LENGTH),
                "bad_webhook_secret", 400)
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            previous = self.webhook_secrets.get(watch_id)
            self.webhook_secrets[watch_id] = secret
            try:
                self._save_webhook_secrets()
            except Exception:
                if previous is None:
                    self.webhook_secrets.pop(watch_id, None)
                else:
                    self.webhook_secrets[watch_id] = previous
                raise PrWatchError(
                    "could not save webhook secret",
                    "state_write_failed", 500)
            return {
                "watch": self.public_watch(watch),
                "webhook": self._webhook_status(watch),
            }

    def clear_webhook_secret(self, watch_id):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            previous = self.webhook_secrets.pop(watch_id, None)
            if previous is not None:
                try:
                    self._save_webhook_secrets()
                except Exception:
                    self.webhook_secrets[watch_id] = previous
                    raise PrWatchError(
                        "could not save webhook secret",
                        "state_write_failed", 500)
            return {
                "watch": self.public_watch(watch),
                "webhook": self._webhook_status(watch),
            }

    def update_recheck_policy(self, watch_id, body):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                raise PrWatchError("watch not found", "not_found", 404)
            policy = _validate_policy_update(
                body, self._effective_policy(watch), require_one=True)
            watch["recheckPolicy"] = policy
            watch["updatedAt"] = self._now_iso()
            self._save()
            return self.public_watch(watch)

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
        now_timestamp = _parse_iso_timestamp(now)
        if now_timestamp is None:
            now_timestamp = self._now_timestamp()
        self._schedule_after_check_locked(
            watch, now_timestamp, "failure")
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
                    now = self._now_iso()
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
                    now = self._now_iso()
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
                    now = self._now_iso()
                    return self._fail_check_locked(
                        watch, now, int(watch.get("polls") or 0) + 1,
                        exc.code, str(exc), secret_list)

            wake_run_id = ""
            result = None
            with self.lock:
                watch = self._find_watch_locked(watch_id)
                if not watch:
                    raise PrWatchError("watch not found", "not_found", 404)
                now = self._now_iso()
                now_timestamp = _parse_iso_timestamp(now)
                if now_timestamp is None:
                    now_timestamp = self._now_timestamp()
                next_polls = int(watch.get("polls") or 0) + 1
                watch["polls"] = next_polls
                watch["lastPollAt"] = now
                watch["updatedAt"] = now
                watch["lastError"] = ""
                watch["lastErrorCode"] = ""
                watch["lastStatus"] = status
                watch["lastFingerprint"] = _observation_fingerprint(status)
                previous_action_fp = watch.get("lastActionFingerprint") or ""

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
                    self._schedule_after_check_locked(
                        watch, now_timestamp, "recovery")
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
                        self._schedule_after_check_locked(
                            watch, now_timestamp, "action",
                            changed_fingerprint=(
                                action_fp != previous_action_fp))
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
                        self._schedule_after_check_locked(
                            watch, now_timestamp, "action",
                            changed_fingerprint=(
                                action_fp != previous_action_fp))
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
                        self._schedule_after_check_locked(
                            watch, now_timestamp, "action",
                            changed_fingerprint=False)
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
                            self._schedule_after_check_locked(
                                watch, now_timestamp, "action",
                                changed_fingerprint=(
                                    action_fp != previous_action_fp))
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
                                    self._schedule_after_check_locked(
                                        watch, now_timestamp, "action",
                                        changed_fingerprint=(
                                            action_fp != previous_action_fp))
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
                                    self._schedule_after_check_locked(
                                        watch, now_timestamp, "failure")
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
                                self._schedule_after_check_locked(
                                    watch, now_timestamp, "action",
                                    changed_fingerprint=(
                                        action_fp != previous_action_fp))
                                self._save()
                                if (action.get("triggered")
                                        and callable(self.action_observer)):
                                    try:
                                        self.action_observer(watch, status, action)
                                    except Exception:
                                        pass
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

    # --------------------------------------------------------------- webhook

    @staticmethod
    def _header_value(headers, name):
        if headers is None:
            return ""
        try:
            value = headers.get(name)
        except Exception:
            value = None
        if value is None:
            wanted = name.lower()
            try:
                items = headers.items()
            except Exception:
                items = ()
            for key, item in items:
                if str(key).lower() == wanted:
                    value = item
                    break
        return str(value or "").strip()

    @staticmethod
    def _verify_webhook_auth(raw_body, headers, secrets_list):
        token = PrWatchStore._header_value(
            headers, "X-Agent-Office-Webhook-Token")
        if not token:
            token = PrWatchStore._header_value(headers, "X-Webhook-Token")
        if not token:
            auth = PrWatchStore._header_value(headers, "Authorization")
            if auth.lower().startswith("bearer "):
                token = auth[7:].strip()
        signature = PrWatchStore._header_value(
            headers, "X-Hub-Signature-256")
        for secret in secrets_list:
            if token and hmac.compare_digest(token, secret):
                return True
            if signature:
                expected = "sha256=" + hmac.new(
                    secret.encode("utf-8"),
                    raw_body,
                    hashlib.sha256).hexdigest()
                if hmac.compare_digest(signature.lower(), expected):
                    return True
        return False

    @staticmethod
    def _pr_number(value):
        if isinstance(value, bool):
            return 0
        try:
            number = int(value)
        except (TypeError, ValueError):
            return 0
        return number if 1 <= number <= 999999999999 else 0

    @staticmethod
    def _pr_number_from_url(value):
        if not isinstance(value, str):
            return 0
        try:
            parts = [part for part in urlsplit(value).path.split("/") if part]
        except ValueError:
            return 0
        if len(parts) >= 4 and parts[-2] == "pull":
            return PrWatchStore._pr_number(parts[-1])
        return 0

    @staticmethod
    def _repo_from_payload(payload):
        repository = payload.get("repository")
        if not isinstance(repository, dict):
            return ""
        raw = str(repository.get("full_name") or "").strip()
        if not REPO_FULL_NAME_RE.fullmatch(raw):
            return ""
        owner, repo = raw.split("/", 1)
        if owner in (".", "..") or repo in (".", ".."):
            return ""
        return raw.lower()

    @staticmethod
    def _branch_name(value):
        raw = str(value or "").strip()
        if (not raw or len(raw) > MAX_BRANCH_LENGTH or
                CONTROL_RE.search(raw) or WHITESPACE_RE.search(raw)):
            return ""
        return raw

    def _classify_webhook_event(self, event, payload):
        info = {
            "event": event,
            "action": "",
            "signal": "update",
            "resetFingerprint": False,
            "repo": self._repo_from_payload(payload),
            "numbers": [],
            "branches": [],
        }

        def add_number(value):
            number = self._pr_number(value)
            if number and number not in info["numbers"]:
                info["numbers"].append(number)

        def add_branch(value):
            branch = self._branch_name(value)
            if branch and branch not in info["branches"]:
                info["branches"].append(branch)

        def add_pull_requests(container):
            if not isinstance(container, list):
                return
            for row in container[:20]:
                if isinstance(row, dict):
                    add_number(row.get("number"))

        raw_action = _safe_event_word(payload.get("action"))
        info["action"] = raw_action
        pr = payload.get("pull_request")
        pr = pr if isinstance(pr, dict) else {}
        issue = payload.get("issue")
        issue = issue if isinstance(issue, dict) else {}
        review = payload.get("review")
        review = review if isinstance(review, dict) else {}
        check_run = payload.get("check_run")
        check_run = check_run if isinstance(check_run, dict) else {}
        check_suite = payload.get("check_suite")
        check_suite = check_suite if isinstance(check_suite, dict) else {}
        workflow_run = payload.get("workflow_run")
        workflow_run = workflow_run if isinstance(workflow_run, dict) else {}

        if event == "pull_request":
            add_number(pr.get("number"))
            head = pr.get("head") if isinstance(pr.get("head"), dict) else {}
            add_branch(head.get("ref"))
            if raw_action in ("synchronize", "reopened", "ready_for_review"):
                info["signal"] = "recovery"
                info["resetFingerprint"] = True
        elif event == "issue_comment":
            if issue.get("pull_request"):
                add_number(issue.get("number"))
                info["signal"] = "update"
        elif event == "check_run":
            add_pull_requests(check_run.get("pull_requests"))
            add_branch(check_run.get("head_branch"))
            nested_suite = payload.get("check_suite")
            if isinstance(nested_suite, dict):
                add_branch(nested_suite.get("head_branch"))
            conclusion = str(
                check_run.get("conclusion") or "").strip().upper()
            status = str(check_run.get("status") or "").strip().upper()
            if conclusion in FAIL_CHECK_VALUES:
                info["signal"] = "failure"
            elif conclusion in (PASS_CHECK_VALUES | SKIPPED_CHECK_VALUES):
                info["signal"] = "recovery"
            elif status in CHECK_STATUS_VALUES:
                info["signal"] = "update"
        elif event == "check_suite":
            add_pull_requests(check_suite.get("pull_requests"))
            add_branch(check_suite.get("head_branch"))
            conclusion = str(
                check_suite.get("conclusion") or "").strip().upper()
            if conclusion in FAIL_CHECK_VALUES:
                info["signal"] = "failure"
            elif conclusion in (PASS_CHECK_VALUES | SKIPPED_CHECK_VALUES):
                info["signal"] = "recovery"
        elif event == "pull_request_review":
            add_number(self._pr_number_from_url(payload.get("pull_request_url")))
            add_number(pr.get("number"))
            head = pr.get("head") if isinstance(pr.get("head"), dict) else {}
            add_branch(head.get("ref"))
            state = str(review.get("state") or "").strip().upper()
            if state == "CHANGES_REQUESTED":
                info["signal"] = "failure"
            elif state == "APPROVED":
                info["signal"] = "recovery"
        elif event == "pull_request_review_comment":
            add_number(self._pr_number_from_url(payload.get("pull_request_url")))
            add_number(pr.get("number"))
            head = pr.get("head") if isinstance(pr.get("head"), dict) else {}
            add_branch(head.get("ref"))
        elif event == "workflow_run":
            add_pull_requests(workflow_run.get("pull_requests"))
            add_branch(workflow_run.get("head_branch"))
            conclusion = str(
                workflow_run.get("conclusion") or "").strip().upper()
            if conclusion in FAIL_CHECK_VALUES:
                info["signal"] = "failure"
            elif conclusion == "SUCCESS":
                info["signal"] = "recovery"
        elif event == "status":
            branches = payload.get("branches")
            if isinstance(branches, list):
                for row in branches[:20]:
                    if isinstance(row, dict):
                        add_branch(row.get("name"))
            state = str(payload.get("state") or "").strip().upper()
            if state in ("FAILURE", "ERROR"):
                info["signal"] = "failure"
            elif state == "SUCCESS":
                info["signal"] = "recovery"
        if event != "pull_request":
            add_branch(
                pr.get("head", {}).get("ref")
                if isinstance(pr.get("head"), dict) else "")
        return info

    @staticmethod
    def _watch_pr_target(watch):
        try:
            parsed = urlsplit(str(watch.get("prUrl") or ""))
        except ValueError:
            return "", 0
        match = PR_URL_PATH_RE.fullmatch(parsed.path)
        if not match:
            return "", 0
        return (match.group(1) + "/" + match.group(2)).lower(), \
            int(match.group(3))

    def _matching_watches(self, info, watch_id=""):
        with self.lock:
            rows = [
                copy.deepcopy(row) for row in self.data.get("watches", [])
                if not watch_id or row.get("id") == watch_id
            ]
        matches = []
        for row in rows:
            repo, number = self._watch_pr_target(row)
            if watch_id:
                if info["repo"] and repo != info["repo"]:
                    continue
                if info["numbers"] and number not in info["numbers"]:
                    continue
                if (not info["numbers"] and info["branches"] and
                        row.get("branch") and
                        row.get("branch") not in info["branches"]):
                    continue
                matches.append(row)
                continue
            if not info["repo"]:
                continue
            if repo != info["repo"]:
                continue
            if info["numbers"]:
                if number in info["numbers"]:
                    matches.append(row)
            elif info["branches"]:
                if row.get("branch") in info["branches"]:
                    matches.append(row)
        return matches

    def _ensure_webhook_worker(self):
        with self._webhook_worker_lock:
            if self._webhook_thread and self._webhook_thread.is_alive():
                return
            self._webhook_stop.clear()
            thread = threading.Thread(
                target=self._webhook_worker_loop,
                name="ao-pr-watch-webhook",
                daemon=True,
            )
            self._webhook_thread = thread
            thread.start()

    def _queue_webhook_check(self, watch_id):
        if self._autopoll_thread and self._autopoll_thread.is_alive():
            self._autopoll_wake.set()
            return True
        self._ensure_webhook_worker()
        try:
            self._webhook_queue.put_nowait(watch_id)
            return True
        except queue.Full:
            return False

    def _observe_webhook_event(self, info, headers):
        if not self.webhook_observer:
            return
        delivery_id = _safe_event_word(
            self._header_value(headers, "X-GitHub-Delivery"))
        event = {
            "event": info.get("event", ""),
            "action": info.get("action", ""),
            "signal": info.get("signal", "update"),
            "repo": info.get("repo", ""),
            "prNumbers": list(info.get("numbers") or [])[:20],
            "branches": list(info.get("branches") or [])[:20],
            "deliveryId": delivery_id,
        }
        event["fingerprint"] = _fingerprint({
            "event": event["event"],
            "action": event["action"],
            "signal": event["signal"],
            "repo": event["repo"],
            "prNumbers": event["prNumbers"],
            "branches": event["branches"],
        })
        try:
            self.webhook_observer(event)
        except Exception:
            # PR 看护仍应成功接收 Webhook；工作流触发的错误由自身状态/日志处理。
            return

    def _webhook_worker_loop(self):
        while not self._webhook_stop.is_set():
            try:
                watch_id = self._webhook_queue.get(timeout=0.25)
            except queue.Empty:
                continue
            if watch_id is None:
                break
            try:
                self.run_check(watch_id)
            except PrWatchError:
                continue
            except Exception as exc:
                self._record_autopoll_error(watch_id, exc)

    def ingest_webhook(self, raw_body, headers, watch_id=""):
        raw = raw_body
        if isinstance(raw, str):
            raw = raw.encode("utf-8")
        if not isinstance(raw, bytes):
            raw = b""
        if len(raw) > MAX_WEBHOOK_BODY_BYTES:
            raise PrWatchError(
                "webhook request body is too large",
                "webhook_body_too_large", 413)
        if watch_id and not WATCH_ID_RE.fullmatch(str(watch_id)):
            raise PrWatchError("invalid watch id", "bad_id", 400)
        with self.lock:
            scoped_watch = (
                self._find_watch_locked(watch_id) if watch_id else None)
            secrets_list = []
            if watch_id:
                watch_secret = self.webhook_secrets.get(watch_id)
                if watch_secret:
                    secrets_list.append(watch_secret)
            global_secret = self._global_webhook_secret()
            if global_secret and global_secret not in secrets_list:
                secrets_list.append(global_secret)
        if not secrets_list or not self._verify_webhook_auth(
                raw, headers, secrets_list):
            raise PrWatchError(
                "missing or invalid webhook authentication",
                "webhook_unauthorized", 401)
        if watch_id and not scoped_watch:
            raise PrWatchError("watch not found", "not_found", 404)
        if not raw:
            raise PrWatchError(
                "webhook body is empty", "bad_webhook_payload", 400)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise PrWatchError(
                "webhook body must be valid JSON",
                "bad_webhook_payload", 400)
        if not isinstance(payload, dict):
            raise PrWatchError(
                "webhook body must be a JSON object",
                "bad_webhook_payload", 400)
        event = _safe_event_word(
            self._header_value(headers, "X-GitHub-Event"))
        if not event:
            raise PrWatchError(
                "X-GitHub-Event header is required",
                "bad_webhook_event", 400)
        if event == "ping":
            return 200, {
                "ok": True,
                "event": "ping",
                "pong": True,
                "matched": 0,
                "queued": 0,
            }
        info = self._classify_webhook_event(event, payload)
        matches = self._matching_watches(info, watch_id=watch_id)
        if not matches:
            self._observe_webhook_event(info, headers)
            return 202, {
                "ok": True,
                "event": event,
                "action": info["action"],
                "signal": info["signal"],
                "matched": 0,
                "queued": 0,
            }
        now_timestamp = self._now_timestamp()
        now_iso = self._now_iso(now_timestamp)
        queue_ids = []
        matched_count = 0
        with self.lock:
            for candidate in matches:
                watch = self._find_watch_locked(candidate.get("id"))
                if not watch:
                    continue
                matched_count += 1
                watch["lastWebhookAt"] = now_iso
                watch["lastWebhookEvent"] = event
                watch["lastWebhookAction"] = info["action"]
                watch["lastWebhookSignal"] = info["signal"]
                watch["updatedAt"] = now_iso
                if not watch.get("enabled", True):
                    watch["lastWebhookStatus"] = "watch_paused"
                    continue
                policy = self._effective_policy(watch)
                if info["signal"] == "recovery" and policy.get(
                        "recoveryReset"):
                    watch["consecutiveFailures"] = 0
                    watch["actionBackoffLevel"] = 0
                    if info["resetFingerprint"]:
                        watch["lastActionFingerprint"] = ""
                immediate = (
                    info["signal"] != "failure" or
                    bool(policy.get("failureImmediate")))
                if immediate:
                    watch["nextCheckAt"] = now_iso
                    watch["lastWebhookStatus"] = "queued"
                    queue_ids.append(watch["id"])
                else:
                    if not watch.get("nextCheckAt"):
                        periodic = float(
                            policy.get("periodicSeconds") or 0.0)
                        if periodic > 0:
                            delay = periodic
                        else:
                            delay = self._backoff_delay(
                                policy,
                                max(1, int(
                                    watch.get("consecutiveFailures") or 0) + 1))
                        watch["nextCheckAt"] = self._now_iso(
                            now_timestamp + delay)
                    watch["lastWebhookStatus"] = "scheduled"
            try:
                self._save()
            except Exception:
                raise PrWatchError(
                    "could not persist webhook trigger",
                    "state_write_failed", 500)
        queued = 0
        for watch_id_to_queue in queue_ids:
            if self._queue_webhook_check(watch_id_to_queue):
                queued += 1
        self._observe_webhook_event(info, headers)
        return 202, {
            "ok": True,
            "event": event,
            "action": info["action"],
            "signal": info["signal"],
            "matched": matched_count,
            "queued": queued,
        }

    # ------------------------------------------------------------ 后台轮询

    def process_due_checks(self, now=None, gh_bin=None, runner=None,
                           timeout=None):
        now_timestamp = (
            self._now_timestamp() if now is None else float(now))
        with self.lock:
            due_ids = []
            for row in self.data.get("watches", []):
                if not row.get("enabled"):
                    continue
                next_text = str(row.get("nextCheckAt") or "").strip()
                if not next_text:
                    continue
                next_timestamp = _parse_iso_timestamp(next_text)
                if next_timestamp is None or next_timestamp <= now_timestamp:
                    due_ids.append(row.get("id"))
        results = []
        for watch_id in due_ids:
            if not watch_id:
                continue
            try:
                results.append(self.run_check(
                    watch_id, gh_bin=gh_bin, runner=runner,
                    timeout=timeout))
            except PrWatchError as exc:
                results.append({
                    "watchId": watch_id,
                    "ok": False,
                    "code": exc.code,
                })
            except Exception as exc:
                self._record_autopoll_error(watch_id, exc)
                results.append({
                    "watchId": watch_id,
                    "ok": False,
                    "code": "autopoll_failed",
                })
        return results

    def _autopoll_loop(self, stop_event, interval):
        while not stop_event.is_set():
            if stop_event.is_set():
                break
            self.process_due_checks()
            with self.lock:
                now_timestamp = self._now_timestamp()
                delays = []
                for row in self.data.get("watches", []):
                    if not row.get("enabled"):
                        continue
                    next_text = str(row.get("nextCheckAt") or "").strip()
                    if not next_text:
                        continue
                    next_timestamp = _parse_iso_timestamp(next_text)
                    if next_timestamp is None:
                        delays.append(0.0)
                    else:
                        delays.append(max(
                            0.0, next_timestamp - now_timestamp))
            if delays:
                wait_seconds = min(interval, min(delays))
                wait_seconds = max(0.05, wait_seconds)
            else:
                wait_seconds = interval
            self._autopoll_wake.wait(wait_seconds)
            self._autopoll_wake.clear()

    def _record_autopoll_error(self, watch_id, exc):
        with self.lock:
            watch = self._find_watch_locked(watch_id)
            if not watch:
                return
            now = self._now_iso()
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
            now_timestamp = _parse_iso_timestamp(now)
            if now_timestamp is None:
                now_timestamp = self._now_timestamp()
            self._schedule_after_check_locked(
                watch, now_timestamp, "failure")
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
        self._runtime_interval = interval
        with self._autopoll_lock:
            if self._autopoll_thread and self._autopoll_thread.is_alive():
                return self._autopoll_thread
            stop_event = threading.Event()
            self._autopoll_wake.clear()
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
            self._autopoll_wake.set()
        if (thread is not None and thread.is_alive() and
                thread is not threading.current_thread()):
            thread.join(timeout=max(0.0, float(timeout)))
        with self._autopoll_lock:
            if self._autopoll_thread is thread:
                self._autopoll_thread = None
                self._autopoll_stop = None
        with self._webhook_worker_lock:
            webhook_thread = self._webhook_thread
            self._webhook_stop.set()
            try:
                self._webhook_queue.put_nowait(None)
            except queue.Full:
                pass
        if (webhook_thread is not None and webhook_thread.is_alive() and
                webhook_thread is not threading.current_thread()):
            webhook_thread.join(timeout=max(0.0, float(timeout)))
        with self._webhook_worker_lock:
            if self._webhook_thread is webhook_thread:
                self._webhook_thread = None

