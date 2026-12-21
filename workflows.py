#!/usr/bin/env python3
"""Durable local workflows backed by a single atomic JSON state file.

This module uses only the Python 3.9 standard library. It intentionally keeps
the execution surface small: code steps run an argv vector without a shell,
agent steps use local CLI templates with prompts passed through the
environment, and ask steps pause durably until a human resolves them.
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import signal
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

try:
    import local_agents
except Exception:  # pragma: no cover - optional during partial installs
    local_agents = None


STATE_VERSION = 1
STATE_FILENAME = "workflows.json"

DEFAULT_GLOBAL_CONCURRENCY = 4
MIN_GLOBAL_CONCURRENCY = 1
MAX_GLOBAL_CONCURRENCY = 32
DEFAULT_WORKFLOW_CONCURRENCY = 1
MIN_WORKFLOW_CONCURRENCY = 1
MAX_WORKFLOW_CONCURRENCY = 16
DEFAULT_RUN_TIMEOUT = 3600.0
DEFAULT_STEP_TIMEOUT = 30.0
MIN_TIMEOUT = 0.05
MAX_TIMEOUT = 7 * 24 * 3600.0
DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024
MIN_MAX_OUTPUT_BYTES = 64
MAX_MAX_OUTPUT_BYTES = 64 * 1024
DEFAULT_MAX_RETRIES = 0
MAX_RETRIES = 10
MAX_STEPS = 50
MAX_PARALLEL_CHILDREN = 20
MAX_PARALLEL_CONCURRENCY = 16
MAX_ARGV = 100
MAX_TEXT = 4000
MAX_PROMPT = 16000
MAX_COMMAND = 4000
MAX_NAME = 120
MAX_DESCRIPTION = 2000
MAX_IDEMPOTENCY_KEY = 200
MAX_REASON = 4000
MAX_ANSWER = 4000
MAX_RUNS = 2000
MAX_ASKS = 4000
WEBHOOK_BODY_LIMIT = 64 * 1024
WEBHOOK_TOKEN_LENGTH = 64
DEFAULT_TICK_INTERVAL = 0.5
MIN_TICK_INTERVAL = 0.05
MAX_TICK_INTERVAL = 60.0
DISABLED_VALUES = {"0", "false", "off", "no"}

WORKFLOW_ID_RE = re.compile(r"^wf-[0-9a-f]{12}$")
RUN_ID_RE = re.compile(r"^wr-[0-9a-f]{12}$")
ASK_ID_RE = re.compile(r"^wa-[0-9a-f]{12}$")
STEP_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
PROVIDER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
WEBHOOK_TOKEN_RE = re.compile(r"^[0-9a-f]{64}$")
PR_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
PR_WORD_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
PR_DELIVERY_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
PR_BRANCH_RE = re.compile(r"^[^\s\x00-\x1f\x7f-\x9f]{1,200}$")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]+")
SENSITIVE_KEY_RE = re.compile(
    r"(?i)(?:token|secret|password|passwd|api[_-]?key|authorization|"
    r"credential|cookie)"
)
_URL_CREDENTIAL_RE = re.compile(r"(https?://)([^/\s:@]+):([^/\s@]+)@")
_BEARER_RE = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+")
_TOKEN_PREFIX_RE = re.compile(
    r"(?i)(?:ghp|gho|ghu|ghs|github_pat|xox[baprs]|sk|pk|rk)"
    r"[-_][A-Za-z0-9_-]{6,}"
)
_KEY_VALUE_RE = re.compile(
    r"(?i)((?:token|secret|password|passwd|api[_-]?key|access[_-]?token|"
    r"auth[_-]?token|authorization)\s*[:=]\s*)[^\s,;]+"
)
_TEMPLATE_RE = re.compile(
    r"\{\{\s*("
    r"payload(?:\.[A-Za-z0-9_-]+)*"
    r"|run\.id"
    r"|workflow\.(?:id|name)"
    r"|steps\.[A-Za-z0-9_-]+\.(?:output|answer)"
    r")\s*\}\}"
)

TERMINAL_RUN_STATUSES = {"succeeded", "failed", "cancelled", "timed_out"}
ACTIVE_RUN_STATUSES = {"queued", "running", "waiting_ask"}
ASK_STATUSES = {"pending", "resolved", "cancelled", "expired"}
STEP_TYPES = {"agent", "code", "ask", "parallel"}
PARALLEL_CHILD_TYPES = {"agent", "code"}
PARALLEL_FAILURE_MODES = {"failFast", "collect"}
CONDITION_OPERATORS = {
    "equals", "notEquals", "contains", "notContains",
    "exists", "truthy", "falsy", "in", "gt", "lt",
}
CONDITION_VALUE_OPERATORS = {
    "equals", "notEquals", "contains", "notContains", "in", "gt", "lt",
}
PR_EVENTS = {
    "pull_request", "check_run", "check_suite", "issue_comment",
    "pull_request_review", "pull_request_review_comment", "status",
    "workflow_run",
}
PR_SIGNALS = {"update", "failure", "recovery"}
TERMINAL_STEP_STATUSES = {"succeeded", "failed", "skipped", "cancelled"}
SAFE_CODE_ENV_KEYS = (
    "PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE",
    "TZ", "SYSTEMROOT", "COMSPEC", "PYTHONPATH", "PYTHONHOME",
    "VIRTUAL_ENV", "NODE_PATH",
)


class WorkflowError(RuntimeError):
    """Flat API-facing error with a stable code and HTTP status."""

    def __init__(self, message, code="bad_request", status=400):
        self.code = str(code or "bad_request")
        self.status = int(status or 400)
        super().__init__(redact_text(message, 500))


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


def redact_text(value, limit=300, extra_secrets=None):
    """Redact common credential patterns and known values before storage/output."""
    text = str(value if value is not None else "").replace("\x00", "")
    secrets_list = sorted(
        {
            str(item) for item in (extra_secrets or [])
            if item and len(str(item)) >= 6
        },
        key=len,
        reverse=True,
    )
    for secret in secrets_list:
        text = text.replace(secret, "[redacted]")
    text = _URL_CREDENTIAL_RE.sub(_replacement, text)
    text = _BEARER_RE.sub(_replacement, text)
    text = _TOKEN_PREFIX_RE.sub("[redacted]", text)
    text = _KEY_VALUE_RE.sub(_replacement, text)
    text = CONTROL_RE.sub(" ", text).strip()
    if limit is not None and limit >= 0 and len(text) > limit:
        text = text[:limit].rstrip()
    return text


def _is_sensitive_key(key):
    return bool(SENSITIVE_KEY_RE.search(str(key or "")))


def _payload_secret_values(value):
    found = []
    if isinstance(value, dict):
        for key, item in value.items():
            if _is_sensitive_key(key):
                if isinstance(item, str) and item:
                    found.append(item)
                elif isinstance(item, (int, float)) and not isinstance(item, bool):
                    found.append(str(item))
            found.extend(_payload_secret_values(item))
    elif isinstance(value, list):
        for item in value:
            found.extend(_payload_secret_values(item))
    return found


def _environment_secret_values():
    values = []
    for key, value in os.environ.items():
        if _is_sensitive_key(key) and value and len(str(value)) >= 6:
            values.append(str(value))
    return values


def _redact_public_value(value, extra_secrets=None):
    if isinstance(value, str):
        return redact_text(value, limit=None, extra_secrets=extra_secrets)
    if isinstance(value, list):
        return [_redact_public_value(item, extra_secrets) for item in value]
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if (_is_sensitive_key(key) and
                    not isinstance(item, (bool, type(None)))):
                out[key] = "[redacted]"
            else:
                out[key] = _redact_public_value(item, extra_secrets)
        return out
    return value


def _iso_from_timestamp(timestamp):
    try:
        value = float(timestamp)
    except (TypeError, ValueError):
        value = time.time()
    return datetime.datetime.fromtimestamp(
        value, tz=datetime.timezone.utc
    ).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse_timestamp(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    text = str(value or "").strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.timestamp()


def _canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        allow_nan=False,
    )


def _json_size(value):
    return len(_canonical_json(value).encode("utf-8"))


def _clean_text(value, field, max_length, allow_empty=False):
    if not isinstance(value, str):
        raise WorkflowError(field + " must be a string", "bad_" + field, 400)
    text = value.strip()
    if not text and not allow_empty:
        raise WorkflowError(field + " is required", "bad_" + field, 400)
    if len(text) > max_length:
        raise WorkflowError(
            "%s exceeds %d characters" % (field, max_length),
            "bad_" + field,
            400,
        )
    if CONTROL_RE.search(text):
        raise WorkflowError(
            field + " contains control characters", "bad_" + field, 400)
    return text


def _bounded_number(value, field, default, minimum, maximum):
    if value in (None, ""):
        return float(default)
    if isinstance(value, bool):
        raise WorkflowError(field + " must be a number", "bad_" + field, 400)
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise WorkflowError(field + " must be a number", "bad_" + field, 400)
    if not math.isfinite(number):
        raise WorkflowError(field + " must be finite", "bad_" + field, 400)
    if number < minimum or number > maximum:
        raise WorkflowError(
            "%s must be between %s and %s" % (field, minimum, maximum),
            "bad_" + field,
            400,
        )
    if number.is_integer():
        return int(number)
    return number


def _bounded_int(value, field, default, minimum, maximum):
    if value in (None, ""):
        return int(default)
    if isinstance(value, bool):
        raise WorkflowError(field + " must be an integer", "bad_" + field, 400)
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise WorkflowError(field + " must be an integer", "bad_" + field, 400)
    if str(value).strip() not in (str(number), str(float(number))):
        raise WorkflowError(field + " must be an integer", "bad_" + field, 400)
    if number < minimum or number > maximum:
        raise WorkflowError(
            "%s must be between %d and %d" % (field, minimum, maximum),
            "bad_" + field,
            400,
        )
    return number


def _normalize_workspace(value):
    if value in (None, ""):
        return ""
    if not isinstance(value, str):
        raise WorkflowError(
            "workspace must be a directory path", "bad_workspace", 400)
    if len(value) > 1024 or "\x00" in value or CONTROL_RE.search(value):
        raise WorkflowError(
            "workspace path is invalid", "bad_workspace", 400)
    candidate = Path(value).expanduser()
    if not candidate.is_absolute():
        candidate = Path.cwd() / candidate
    try:
        resolved = candidate.resolve()
    except OSError:
        raise WorkflowError(
            "workspace path could not be resolved", "bad_workspace", 400)
    if not resolved.is_dir():
        raise WorkflowError(
            "workspace must be an existing directory", "bad_workspace", 400)
    return str(resolved)


def _is_within(root, candidate):
    try:
        return os.path.commonpath(
            [str(Path(root).resolve()), str(Path(candidate).resolve())]
        ) == str(Path(root).resolve())
    except (OSError, ValueError):
        return False


def _normalize_cwd(value, workspace):
    if value in (None, ""):
        return ""
    if not isinstance(value, str):
        raise WorkflowError("cwd must be a string", "bad_cwd", 400)
    text = value.strip()
    if (not text or len(text) > 1024 or "\x00" in text or
            CONTROL_RE.search(text) or "\\" in text):
        raise WorkflowError("cwd is invalid", "bad_cwd", 400)
    candidate = Path(text)
    if candidate.is_absolute():
        if not workspace:
            raise WorkflowError(
                "absolute cwd requires a workflow workspace", "bad_cwd", 400)
        root = Path(workspace).resolve()
        if not _is_within(root, candidate):
            raise WorkflowError(
                "cwd must stay inside the workflow workspace", "bad_cwd", 400)
        rel = os.path.relpath(str(candidate.resolve()), str(root))
        return "" if rel == "." else Path(rel).as_posix()
    if any(part == ".." for part in candidate.parts):
        raise WorkflowError(
            "cwd must not escape the workspace", "bad_cwd", 400)
    normalized = candidate.as_posix()
    return "" if normalized == "." else normalized


def _normalize_condition_operator(raw):
    value = str(raw or "equals").strip()
    aliases = {
        "equal": "equals",
        "not_equals": "notEquals",
        "notequals": "notEquals",
        "not_contains": "notContains",
        "notcontains": "notContains",
    }
    normalized = aliases.get(value, value)
    if normalized not in CONDITION_OPERATORS:
        raise WorkflowError(
            "when operator is not supported", "bad_when", 400)
    return normalized


def _normalize_when(raw, step_id):
    if raw in (None, ""):
        return None
    if not isinstance(raw, dict):
        raise WorkflowError(
            "step %s when must be an object" % step_id,
            "bad_when",
            400,
        )
    path = raw.get("path")
    if not isinstance(path, str):
        raise WorkflowError(
            "step %s when.path is required" % step_id, "bad_when", 400)
    path = path.strip()
    if not path or len(path) > 300 or CONTROL_RE.search(path):
        raise WorkflowError(
            "step %s when.path is invalid" % step_id, "bad_when", 400)
    if path != "payload" and not re.fullmatch(
            r"payload(?:\.[A-Za-z0-9_-]+)+", path):
        if path.startswith("steps."):
            remainder = path[6:]
            marker = remainder.rfind(".")
            ref = remainder[:marker] if marker > 0 else ""
            field = remainder[marker + 1:] if marker > 0 else ""
            if (not STEP_ID_RE.fullmatch(ref) or
                    field not in {"output", "answer", "status", "exitCode"}):
                raise WorkflowError(
                    "step %s when.path must reference payload or a previous "
                    "step result" % step_id,
                    "bad_when",
                    400,
                )
        else:
            raise WorkflowError(
                "step %s when.path must reference payload or a previous "
                "step result" % step_id,
                "bad_when",
                400,
            )
    operator = _normalize_condition_operator(
        raw.get("operator", raw.get("op", "equals")))
    condition = {"path": path, "operator": operator}
    if operator in CONDITION_VALUE_OPERATORS:
        if "value" not in raw:
            raise WorkflowError(
                "step %s when.value is required" % step_id,
                "bad_when",
                400,
            )
        value = copy.deepcopy(raw.get("value"))
        try:
            if _json_size(value) > 4096:
                raise WorkflowError(
                    "step %s when.value is too large" % step_id,
                    "bad_when",
                    400,
                )
        except (TypeError, ValueError):
            raise WorkflowError(
                "step %s when.value must be JSON serializable" % step_id,
                "bad_when",
                400,
            )
        if operator == "in" and not isinstance(value, list):
            raise WorkflowError(
                "step %s when.value must be an array for in" % step_id,
                "bad_when",
                400,
            )
        if (operator in {"gt", "lt"} and
                (isinstance(value, bool) or
                 not isinstance(value, (int, float)))):
            raise WorkflowError(
                "step %s when.value must be a number for %s" %
                (step_id, operator),
                "bad_when",
                400,
            )
        condition["value"] = value
    return condition


def _condition_step_ref(condition):
    path = str((condition or {}).get("path") or "")
    if not path.startswith("steps."):
        return ""
    remainder = path[6:]
    marker = remainder.rfind(".")
    return remainder[:marker] if marker > 0 else ""


def _allocate_step_id(raw_id, index, used_ids, fallback_base=""):
    if raw_id in (None, ""):
        if fallback_base:
            prefix = fallback_base[:46].rstrip("._:-") or "step"
            base_id = "%s-%d" % (prefix, index)
        else:
            base_id = "step-%d" % index
        step_id = base_id
        suffix = 2
        while step_id in used_ids:
            step_id = "%s-%d" % (base_id, suffix)
            suffix += 1
    else:
        if not isinstance(raw_id, str) or not STEP_ID_RE.fullmatch(raw_id):
            raise WorkflowError(
                "step %d id is invalid" % index, "bad_step_id", 400)
        step_id = raw_id
    if step_id in used_ids:
        raise WorkflowError(
            "duplicate step id: " + step_id, "duplicate_step_id", 400)
    return step_id


def _normalize_parallel_failure_mode(raw):
    value = str(raw or "failFast").strip()
    normalized = {
        "fail_fast": "failFast",
        "fail-fast": "failFast",
        "failfast": "failFast",
        "collectall": "collect",
        "collect_all": "collect",
        "collect-all": "collect",
    }.get(value, value)
    if normalized not in PARALLEL_FAILURE_MODES:
        raise WorkflowError(
            "parallel failureMode must be failFast or collect",
            "bad_parallel_failure_mode",
            400,
        )
    return normalized


def _normalize_one_step(
    raw,
    index,
    workspace,
    used_ids,
    allow_parallel=True,
    allow_flow=True,
    fallback_base="",
):
    if not isinstance(raw, dict):
        raise WorkflowError(
            "step %d must be an object" % index, "bad_steps", 400)
    step_type = str(raw.get("type") or "").strip().lower()
    if step_type not in STEP_TYPES:
        raise WorkflowError(
            "step %d type must be agent, code, ask, or parallel" % index,
            "bad_step_type",
            400,
        )
    if not allow_parallel and step_type == "parallel":
        raise WorkflowError(
            "parallel steps cannot be nested",
            "bad_parallel_step",
            400,
        )
    if not allow_parallel and step_type not in PARALLEL_CHILD_TYPES:
        raise WorkflowError(
            "parallel child steps must be agent or code",
            "bad_parallel_step",
            400,
        )
    raw_id = raw.get("id", raw.get("stepId"))
    step_id = _allocate_step_id(
        raw_id, index, used_ids, fallback_base=fallback_base)
    used_ids.add(step_id)

    step = {"id": step_id, "type": step_type}
    if raw.get("name") not in (None, ""):
        step["name"] = _clean_text(raw.get("name"), "name", 120)
    if step_type in ("agent", "code", "parallel"):
        step["timeoutSeconds"] = _bounded_number(
            raw.get("timeoutSeconds"),
            "timeoutSeconds",
            DEFAULT_STEP_TIMEOUT,
            MIN_TIMEOUT,
            MAX_TIMEOUT,
        )
    elif raw.get("timeoutSeconds") not in (None, ""):
        step["timeoutSeconds"] = _bounded_number(
            raw.get("timeoutSeconds"),
            "timeoutSeconds",
            DEFAULT_STEP_TIMEOUT,
            MIN_TIMEOUT,
            MAX_TIMEOUT,
        )
    step["maxRetries"] = _bounded_int(
        raw.get("maxRetries"),
        "maxRetries",
        DEFAULT_MAX_RETRIES,
        0,
        MAX_RETRIES,
    )
    step["maxOutputBytes"] = _bounded_int(
        raw.get("maxOutputBytes"),
        "maxOutputBytes",
        DEFAULT_MAX_OUTPUT_BYTES,
        MIN_MAX_OUTPUT_BYTES,
        MAX_MAX_OUTPUT_BYTES,
    )

    if allow_flow:
        condition = _normalize_when(raw.get("when"), step_id)
        if condition:
            step["when"] = condition
        for field in ("next", "onFailure"):
            value = raw.get(field)
            if value in (None, ""):
                continue
            if not isinstance(value, str):
                raise WorkflowError(
                    "step %s %s must be a step id or end" %
                    (step_id, field),
                    "bad_" + field,
                    400,
                )
            target = value.strip()
            if target != "end" and not STEP_ID_RE.fullmatch(target):
                raise WorkflowError(
                    "step %s %s is invalid" % (step_id, field),
                    "bad_" + field,
                    400,
                )
            step[field] = target
    else:
        condition = _normalize_when(raw.get("when"), step_id)
        if condition:
            step["when"] = condition
        if raw.get("next") not in (None, "") or raw.get(
                "onFailure") not in (None, ""):
            raise WorkflowError(
                "parallel child steps cannot define next or onFailure",
                "bad_parallel_step",
                400,
            )

    if step_type == "parallel":
        if raw.get("cwd") not in (None, ""):
            raise WorkflowError(
                "parallel steps do not accept cwd",
                "bad_parallel_step",
                400,
            )
        raw_children = raw.get("steps")
        if not isinstance(raw_children, list) or not raw_children:
            raise WorkflowError(
                "parallel step %s requires at least one child step" % step_id,
                "bad_parallel_steps",
                400,
            )
        if len(raw_children) > MAX_PARALLEL_CHILDREN:
            raise WorkflowError(
                "parallel step %s exceeds %d child steps" %
                (step_id, MAX_PARALLEL_CHILDREN),
                "bad_parallel_steps",
                400,
            )
        default_workers = min(4, len(raw_children))
        step["maxConcurrency"] = _bounded_int(
            raw.get("maxConcurrency"),
            "maxConcurrency",
            default_workers,
            1,
            MAX_PARALLEL_CONCURRENCY,
        )
        step["failureMode"] = _normalize_parallel_failure_mode(
            raw.get("failureMode"))
        step["steps"] = [
            _normalize_one_step(
                child,
                child_index,
                workspace,
                used_ids,
                allow_parallel=False,
                allow_flow=False,
                fallback_base=step_id + "-child",
            )
            for child_index, child in enumerate(raw_children, start=1)
        ]
        return step

    cwd = _normalize_cwd(raw.get("cwd"), workspace)
    if cwd:
        step["cwd"] = cwd

    if step_type == "agent":
        prompt = raw.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            raise WorkflowError(
                "agent step %s prompt is required" % step_id,
                "bad_prompt",
                400,
            )
        if len(prompt) > MAX_PROMPT or "\x00" in prompt:
            raise WorkflowError(
                "agent step %s prompt is invalid" % step_id,
                "bad_prompt",
                400,
            )
        step["prompt"] = prompt.strip()
        command = raw.get("command")
        if command not in (None, ""):
            if (not isinstance(command, str) or len(command) > MAX_COMMAND
                    or "\x00" in command):
                raise WorkflowError(
                    "agent step %s command is invalid" % step_id,
                    "bad_command",
                    400,
                )
            step["command"] = command.strip()
        else:
            provider = raw.get("providerId")
            if provider in (None, ""):
                provider = "codex"
            if (not isinstance(provider, str) or
                    not PROVIDER_RE.fullmatch(provider.strip())):
                raise WorkflowError(
                    "agent step %s providerId is invalid" % step_id,
                    "bad_provider",
                    400,
                )
            step["providerId"] = provider.strip()
    elif step_type == "code":
        argv = raw.get("argv")
        if not isinstance(argv, list) or not argv:
            raise WorkflowError(
                "code step %s requires a non-empty argv array" % step_id,
                "bad_argv",
                400,
            )
        if len(argv) > MAX_ARGV:
            raise WorkflowError(
                "code step %s argv exceeds %d items" % (step_id, MAX_ARGV),
                "bad_argv",
                400,
            )
        clean_argv = []
        for arg in argv:
            if not isinstance(arg, str):
                raise WorkflowError(
                    "code step %s argv must contain strings" % step_id,
                    "bad_argv",
                    400,
                )
            if len(arg) > MAX_TEXT or "\x00" in arg:
                raise WorkflowError(
                    "code step %s argv argument is invalid" % step_id,
                    "bad_argv",
                    400,
                )
            clean_argv.append(arg)
        step["argv"] = clean_argv
    else:
        question = raw.get("question")
        if not isinstance(question, str) or not question.strip():
            raise WorkflowError(
                "ask step %s question is required" % step_id,
                "bad_question",
                400,
            )
        if len(question) > MAX_TEXT or "\x00" in question:
            raise WorkflowError(
                "ask step %s question is invalid" % step_id,
                "bad_question",
                400,
            )
        step["question"] = question.strip()
        options = raw.get("options")
        clean_options = []
        if options is not None:
            if not isinstance(options, list) or len(options) > 20:
                raise WorkflowError(
                    "ask step %s options must be an array" % step_id,
                    "bad_options",
                    400,
                )
            for option in options:
                if (not isinstance(option, str) or not option.strip()
                        or len(option) > 500 or "\x00" in option):
                    raise WorkflowError(
                        "ask step %s options must be non-empty strings" %
                        step_id,
                        "bad_options",
                        400,
                    )
                cleaned = option.strip()
                if cleaned not in clean_options:
                    clean_options.append(cleaned)
        step["options"] = clean_options
        required_reason = raw.get("requiredReason", False)
        if not isinstance(required_reason, bool):
            raise WorkflowError(
                "ask step %s requiredReason must be a boolean" % step_id,
                "bad_required_reason",
                400,
            )
        step["requiredReason"] = required_reason
    return step


def _count_steps(steps):
    total = 0
    for step in steps:
        total += 1
        if step.get("type") == "parallel":
            total += len(step.get("steps") or [])
    return total


def _validate_step_references(steps):
    top_by_id = {step.get("id"): index for index, step in enumerate(steps)}
    for index, step in enumerate(steps):
        if step.get("type") == "parallel":
            for child in step.get("steps") or []:
                condition = child.get("when")
                ref = _condition_step_ref(condition)
                if ref and (
                        ref not in top_by_id or top_by_id[ref] >= index):
                    raise WorkflowError(
                        "step %s when may only reference payload or previous "
                        "top-level steps" % child.get("id"),
                        "bad_when_step",
                        400,
                    )
        else:
            condition = step.get("when")
            ref = _condition_step_ref(condition)
            if ref and (ref not in top_by_id or top_by_id[ref] >= index):
                raise WorkflowError(
                    "step %s when may only reference payload or previous "
                    "steps" % step.get("id"),
                    "bad_when_step",
                    400,
                )
        for field in ("next", "onFailure"):
            target = step.get(field)
            if target and target != "end" and target not in top_by_id:
                raise WorkflowError(
                    "step %s %s target does not exist" %
                    (step.get("id"), field),
                    "bad_" + field,
                    400,
                )
            if target == step.get("id"):
                raise WorkflowError(
                    "step %s cannot jump to itself" % step.get("id"),
                    "workflow_cycle",
                    400,
                )

    adjacency = {index: [] for index in range(len(steps))}
    for index, step in enumerate(steps):
        next_target = step.get("next")
        if next_target == "end":
            pass
        elif next_target:
            adjacency[index].append(top_by_id[next_target])
        elif index + 1 < len(steps):
            adjacency[index].append(index + 1)
        failure_target = step.get("onFailure")
        if failure_target and failure_target != "end":
            adjacency[index].append(top_by_id[failure_target])

    visiting = set()
    visited = set()

    def visit(node):
        if node in visiting:
            raise WorkflowError(
                "workflow control flow must not contain cycles",
                "workflow_cycle",
                400,
            )
        if node in visited:
            return
        visiting.add(node)
        for target in adjacency[node]:
            visit(target)
        visiting.remove(node)
        visited.add(node)

    for node in range(len(steps)):
        visit(node)


def _normalize_steps(raw_steps, workspace):
    if not isinstance(raw_steps, list):
        raise WorkflowError("steps must be an array", "bad_steps", 400)
    if not raw_steps:
        raise WorkflowError(
            "steps must contain at least one step", "bad_steps", 400)
    if len(raw_steps) > MAX_STEPS:
        raise WorkflowError(
            "steps exceeds %d items" % MAX_STEPS, "bad_steps", 400)
    used_ids = set()
    out = [
        _normalize_one_step(
            raw,
            index,
            workspace,
            used_ids,
            allow_parallel=True,
            allow_flow=True,
        )
        for index, raw in enumerate(raw_steps, start=1)
    ]
    if _count_steps(out) > MAX_STEPS:
        raise WorkflowError(
            "steps and parallel children exceed %d total items" % MAX_STEPS,
            "bad_steps",
            400,
        )
    _validate_step_references(out)
    return out


def _empty_pr_trigger():
    return {
        "enabled": False,
        "events": [],
        "actions": [],
        "signals": [],
        "repositories": [],
        "branches": [],
    }


def _normalize_filter_list(raw, field, max_items, pattern=None, allowed=None):
    if raw in (None, ""):
        return []
    if not isinstance(raw, list):
        raise WorkflowError(
            "prTrigger.%s must be an array" % field,
            "bad_pr_trigger",
            400,
        )
    if len(raw) > max_items:
        raise WorkflowError(
            "prTrigger.%s exceeds %d items" % (field, max_items),
            "bad_pr_trigger",
            400,
        )
    out = []
    for item in raw:
        if not isinstance(item, str):
            raise WorkflowError(
                "prTrigger.%s must contain strings" % field,
                "bad_pr_trigger",
                400,
            )
        value = item.strip()
        if not value or (allowed and value != "*" and value not in allowed):
            raise WorkflowError(
                "prTrigger.%s contains an unsupported value" % field,
                "bad_pr_trigger",
                400,
            )
        if pattern and value != "*" and not pattern.fullmatch(value):
            raise WorkflowError(
                "prTrigger.%s contains an invalid value" % field,
                "bad_pr_trigger",
                400,
            )
        if value not in out:
            out.append(value)
    return out


def _normalize_pr_trigger(raw):
    if raw in (None, "", False):
        return _empty_pr_trigger()
    if not isinstance(raw, dict):
        raise WorkflowError(
            "prTrigger must be an object", "bad_pr_trigger", 400)
    enabled = raw.get("enabled", True)
    if not isinstance(enabled, bool):
        raise WorkflowError(
            "prTrigger.enabled must be a boolean",
            "bad_pr_trigger",
            400,
        )
    return {
        "enabled": enabled,
        "events": _normalize_filter_list(
            raw.get("events"), "events", 20, allowed=PR_EVENTS),
        "actions": _normalize_filter_list(
            raw.get("actions"), "actions", 30, pattern=PR_WORD_RE),
        "signals": _normalize_filter_list(
            raw.get("signals"), "signals", 3, allowed=PR_SIGNALS),
        "repositories": _normalize_filter_list(
            raw.get("repositories"), "repositories", 30,
            pattern=PR_REPO_RE),
        "branches": _normalize_filter_list(
            raw.get("branches"), "branches", 30, pattern=PR_BRANCH_RE),
    }


def _normalize_definition_payload(body, existing=None):
    if not isinstance(body, dict):
        raise WorkflowError(
            "request body must be an object", "bad_request", 400)
    existing = existing if isinstance(existing, dict) else {}
    if body.get("name") is not None or existing.get("name"):
        name_value = body.get("name", existing.get("name"))
        name = _clean_text(name_value, "name", MAX_NAME)
    else:
        raise WorkflowError("name is required", "bad_name", 400)
    description_value = body.get("description", existing.get("description", ""))
    description = _clean_text(
        description_value, "description", MAX_DESCRIPTION, allow_empty=True)

    workspace_value = body.get("workspace", existing.get("workspace", ""))
    workspace = _normalize_workspace(workspace_value)
    max_concurrency = _bounded_int(
        body.get("maxConcurrency", existing.get(
            "maxConcurrency", DEFAULT_WORKFLOW_CONCURRENCY)),
        "maxConcurrency",
        DEFAULT_WORKFLOW_CONCURRENCY,
        MIN_WORKFLOW_CONCURRENCY,
        MAX_WORKFLOW_CONCURRENCY,
    )
    timeout_seconds = _bounded_number(
        body.get("timeoutSeconds", existing.get(
            "timeoutSeconds", DEFAULT_RUN_TIMEOUT)),
        "timeoutSeconds",
        DEFAULT_RUN_TIMEOUT,
        MIN_TIMEOUT,
        MAX_TIMEOUT,
    )
    if "everySeconds" in body:
        every_raw = body.get("everySeconds")
    else:
        every_raw = existing.get("everySeconds")
    if every_raw in (None, ""):
        every_seconds = None
    else:
        every_seconds = _bounded_number(
            every_raw, "everySeconds", 60.0, MIN_TIMEOUT, MAX_TIMEOUT)

    if "steps" in body:
        steps = _normalize_steps(body.get("steps"), workspace)
    elif existing.get("steps"):
        steps = _normalize_steps(existing.get("steps"), workspace)
    else:
        raise WorkflowError(
            "steps must contain at least one step", "bad_steps", 400)
    if "prTrigger" in body:
        pr_trigger = _normalize_pr_trigger(body.get("prTrigger"))
    elif existing.get("prTrigger") is not None:
        pr_trigger = _normalize_pr_trigger(existing.get("prTrigger"))
    else:
        pr_trigger = _empty_pr_trigger()

    return {
        "name": name,
        "description": description,
        "workspace": workspace,
        "maxConcurrency": max_concurrency,
        "timeoutSeconds": timeout_seconds,
        "everySeconds": every_seconds,
        "steps": steps,
        "prTrigger": pr_trigger,
    }


def _normalize_payload(payload, limit=WEBHOOK_BODY_LIMIT):
    if payload is None:
        return {}
    if not isinstance(payload, dict):
        raise WorkflowError(
            "payload must be a JSON object", "bad_payload", 400)
    try:
        size = _json_size(payload)
    except (TypeError, ValueError):
        raise WorkflowError(
            "payload must be JSON serializable", "bad_payload", 400)
    if size > limit:
        raise WorkflowError(
            "payload exceeds %d bytes" % limit,
            "payload_too_large",
            413,
        )
    return copy.deepcopy(payload)


def _normalize_idempotency_key(value):
    if value in (None, ""):
        return ""
    if not isinstance(value, str):
        raise WorkflowError(
            "idempotencyKey must be a string", "bad_idempotency_key", 400)
    key = value.strip()
    if (not key or len(key) > MAX_IDEMPOTENCY_KEY or
            CONTROL_RE.search(key) or "\n" in key or "\r" in key):
        raise WorkflowError(
            "idempotencyKey is invalid", "bad_idempotency_key", 400)
    return key


def _pending_run_summary(run):
    return {
        "id": run.get("id", ""),
        "workflowId": run.get("workflowId", ""),
        "workflowName": run.get("workflowName", ""),
        "status": run.get("status", "queued"),
        "createdAt": run.get("createdAt", ""),
        "updatedAt": run.get("updatedAt", ""),
    }


def _normalize_loaded_definition(raw):
    if not isinstance(raw, dict):
        return None
    workflow_id = str(raw.get("id") or "")
    if not WORKFLOW_ID_RE.fullmatch(workflow_id):
        return None
    name = str(raw.get("name") or "").strip()
    steps = raw.get("steps")
    if not name or not isinstance(steps, list) or not steps:
        return None
    row = copy.deepcopy(raw)
    token = str(row.get("webhookToken") or "")
    if not WEBHOOK_TOKEN_RE.fullmatch(token):
        row["webhookToken"] = secrets.token_hex(WEBHOOK_TOKEN_LENGTH // 2)
    row["webhookEnabled"] = bool(row.get("webhookEnabled", True))
    row.setdefault("description", "")
    row.setdefault("workspace", "")
    row.setdefault("maxConcurrency", DEFAULT_WORKFLOW_CONCURRENCY)
    row.setdefault("timeoutSeconds", DEFAULT_RUN_TIMEOUT)
    row.setdefault("everySeconds", None)
    row.setdefault("scheduleNextAt", "")
    try:
        row["prTrigger"] = _normalize_pr_trigger(row.get("prTrigger"))
    except WorkflowError:
        row["prTrigger"] = _empty_pr_trigger()
    row.setdefault("createdAt", "")
    row.setdefault("updatedAt", row.get("createdAt", ""))
    return row


def _normalize_loaded_step_state(raw, fallback_step=None):
    if not isinstance(raw, dict):
        return None
    fallback_step = fallback_step if isinstance(fallback_step, dict) else {}
    row = copy.deepcopy(raw)
    row.setdefault("stepId", fallback_step.get("id", ""))
    row.setdefault("type", fallback_step.get("type", ""))
    row.setdefault("name", fallback_step.get("name", ""))
    row.setdefault("status", "pending")
    row.setdefault("attempts", 0)
    row.setdefault("startedAt", "")
    row.setdefault("endedAt", "")
    row.setdefault("output", "")
    row.setdefault("error", "")
    row.setdefault("exitCode", None)
    row.setdefault("outputTruncated", False)
    row.setdefault("recoveryCount", 0)
    row.setdefault("skipReason", "")
    if row.get("type") == "parallel" or isinstance(row.get("children"), list):
        source_steps = fallback_step.get("steps")
        source_steps = source_steps if isinstance(source_steps, list) else []
        source_by_id = {
            step.get("id"): step for step in source_steps
            if isinstance(step, dict)
        }
        children = []
        raw_children = row.get("children")
        if not isinstance(raw_children, list) and row.get("type") == "parallel":
            row["children"] = [
                _new_step_state(step) for step in source_steps
            ]
            raw_children = row["children"]
        for index, child in enumerate(raw_children or []):
            fallback = source_by_id.get(
                child.get("stepId") if isinstance(child, dict) else "",
                source_steps[index] if index < len(source_steps) else {},
            )
            normalized = _normalize_loaded_step_state(child, fallback)
            if normalized:
                children.append(normalized)
        row["children"] = children
        row.setdefault("result", {})
        row.setdefault(
            "failureMode", fallback_step.get("failureMode", "failFast"))
    return row


def _normalize_loaded_run(raw):
    if not isinstance(raw, dict):
        return None
    run_id = str(raw.get("id") or "")
    workflow_id = str(raw.get("workflowId") or "")
    if not RUN_ID_RE.fullmatch(run_id) or not workflow_id:
        return None
    row = copy.deepcopy(raw)
    status = str(row.get("status") or "queued")
    if status not in ACTIVE_RUN_STATUSES | TERMINAL_RUN_STATUSES:
        row["status"] = "failed"
        row["error"] = row.get("error") or "invalid_persisted_status"
    row.setdefault("steps", [])
    row.setdefault("stepStates", [])
    source_steps = row.get("steps") if isinstance(row.get("steps"), list) else []
    row.setdefault("payload", {})
    row.setdefault("cancelRequested", False)
    row.setdefault("currentStepIndex", 0)
    row.setdefault("currentStepId", "")
    row.setdefault("startedAt", "")
    row.setdefault("finishedAt", "")
    row.setdefault("error", "")
    row.setdefault("partialFailure", False)
    row.setdefault("lastCheckpointAt", row.get("updatedAt", ""))
    row.setdefault("trigger", {"type": "manual", "at": row.get("createdAt", "")})
    if not isinstance(row.get("stepStates"), list):
        row["stepStates"] = []
    else:
        normalized_states = []
        for index, state in enumerate(row.get("stepStates") or []):
            fallback_step = (
                source_steps[index] if index < len(source_steps) else {})
            normalized = _normalize_loaded_step_state(state, fallback_step)
            if normalized:
                normalized_states.append(normalized)
        row["stepStates"] = normalized_states
    if row.get("currentStepIndex") is None:
        row["currentStepIndex"] = 0
    if not isinstance(row.get("currentStepIndex"), int):
        row["currentStepIndex"] = 0
    row["partialFailure"] = bool(row.get("partialFailure", False))
    return row


def _normalize_loaded_ask(raw):
    if not isinstance(raw, dict):
        return None
    ask_id = str(raw.get("id") or "")
    if not ASK_ID_RE.fullmatch(ask_id):
        return None
    row = copy.deepcopy(raw)
    if row.get("status") not in ASK_STATUSES:
        row["status"] = "pending"
    row.setdefault("options", [])
    row.setdefault("requiredReason", False)
    row.setdefault("answer", "")
    row.setdefault("reason", "")
    row.setdefault("createdAt", "")
    row.setdefault("resolvedAt", "")
    row.setdefault("expiredAt", "")
    return row


def _safe_relpath(root, relative):
    if not relative:
        return Path(root).resolve()
    candidate = Path(relative)
    if candidate.is_absolute():
        raise WorkflowError("cwd must be relative", "bad_cwd", 400)
    if any(part == ".." for part in candidate.parts):
        raise WorkflowError("cwd escapes the workspace", "bad_cwd", 403)
    resolved = (Path(root) / candidate).resolve()
    if not _is_within(root, resolved):
        raise WorkflowError("cwd escapes the workspace", "bad_cwd", 403)
    return resolved


def _render_template(text, variables):
    def replace(match):
        path = match.group(1).split(".")
        value = variables
        for part in path:
            if not isinstance(value, dict) or part not in value:
                return ""
            value = value[part]
        if isinstance(value, (dict, list)):
            try:
                return _canonical_json(value)
            except (TypeError, ValueError):
                return str(value)
        if value is None:
            return ""
        return str(value)

    return _TEMPLATE_RE.sub(replace, str(text or ""))


def _template_variables(run):
    steps = {}

    def add_state(item):
        if not isinstance(item, dict):
            return
        step_id = str(item.get("stepId") or "")
        if step_id:
            output = str(item.get("output") or "")
            steps[step_id] = {
                "output": output,
                "answer": output,
                "status": str(item.get("status") or ""),
                "exitCode": item.get("exitCode"),
            }
        for child in item.get("children") or []:
            add_state(child)

    for item in run.get("stepStates") or []:
        add_state(item)
    return {
        "payload": copy.deepcopy(run.get("payload") or {}),
        "run": {"id": str(run.get("id") or "")},
        "workflow": {
            "id": str(run.get("workflowId") or ""),
            "name": str(run.get("workflowName") or ""),
        },
        "steps": steps,
    }


def _decode_limited(raw_bytes, limit):
    if not raw_bytes:
        return "", False
    truncated = len(raw_bytes) > limit
    data = raw_bytes[:limit]
    return data.decode("utf-8", errors="replace"), truncated


def _terminate_process(proc):
    if proc is None or proc.poll() is not None:
        return
    if os.name != "nt":
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
        except (OSError, ProcessLookupError):
            pass
        try:
            proc.wait(timeout=0.2)
            return
        except subprocess.TimeoutExpired:
            pass
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            return
        except (OSError, ProcessLookupError):
            pass
    try:
        proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=1.0)
    except (subprocess.TimeoutExpired, OSError):
        pass


def _new_step_state(step):
    state = {
        "stepId": step.get("id", ""),
        "type": step.get("type", ""),
        "name": step.get("name", ""),
        "status": "pending",
        "attempts": 0,
        "startedAt": "",
        "endedAt": "",
        "output": "",
        "error": "",
        "exitCode": None,
        "outputTruncated": False,
        "recoveryCount": 0,
        "skipReason": "",
    }
    if step.get("type") == "parallel":
        state["children"] = [
            _new_step_state(child) for child in step.get("steps") or []
        ]
        state["result"] = {}
        state["failureMode"] = step.get("failureMode", "failFast")
    return state


def _find_step_state(states, step_id):
    for state in states or []:
        if not isinstance(state, dict):
            continue
        if state.get("stepId") == step_id:
            return state
        nested = _find_step_state(state.get("children") or [], step_id)
        if nested is not None:
            return nested
    return None


def _parallel_result(state):
    children = [
        child for child in (state.get("children") or [])
        if isinstance(child, dict)
    ]
    counts = {
        "total": len(children),
        "succeeded": sum(
            1 for child in children if child.get("status") == "succeeded"),
        "failed": sum(
            1 for child in children if child.get("status") == "failed"),
        "skipped": sum(
            1 for child in children if child.get("status") == "skipped"),
        "cancelled": sum(
            1 for child in children if child.get("status") == "cancelled"),
    }
    summary = {
        "status": state.get("status", ""),
        "failureMode": state.get("failureMode", ""),
        **counts,
        "children": [
            {
                "stepId": child.get("stepId", ""),
                "status": child.get("status", "pending"),
                "attempts": int(child.get("attempts") or 0),
                "exitCode": child.get("exitCode"),
                "error": child.get("error", ""),
            }
            for child in children
        ],
    }
    return summary


def _condition_path_value(run, path):
    if path == "payload":
        return True, copy.deepcopy(run.get("payload") or {})
    if path.startswith("payload."):
        value = run.get("payload") or {}
        for part in path.split(".")[1:]:
            if not isinstance(value, dict) or part not in value:
                return False, None
            value = value[part]
        return True, copy.deepcopy(value)
    ref = _condition_step_ref({"path": path})
    field = path.rsplit(".", 1)[-1]
    state = _find_step_state(run.get("stepStates") or [], ref)
    if state is None:
        return False, None
    if field == "output":
        return True, str(state.get("output") or "")
    if field == "answer":
        return True, str(state.get("output") or "")
    if field == "status":
        return True, str(state.get("status") or "")
    if field == "exitCode":
        return True, state.get("exitCode")
    return False, None


def _json_equal(left, right):
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if (isinstance(left, (int, float)) and
            isinstance(right, (int, float))):
        return float(left) == float(right)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(
            _json_equal(a, b) for a, b in zip(left, right))
    if isinstance(left, dict) and isinstance(right, dict):
        return (
            set(left.keys()) == set(right.keys()) and
            all(_json_equal(left[key], right[key]) for key in left)
        )
    return left == right


def _evaluate_when(step, run):
    condition = step.get("when")
    if not condition:
        return True
    found, actual = _condition_path_value(run, condition.get("path", ""))
    operator = condition.get("operator", "equals")
    expected = condition.get("value")
    if operator == "exists":
        return found and actual is not None
    if operator == "truthy":
        return found and bool(actual)
    if operator == "falsy":
        return not found or not bool(actual)
    if not found:
        return False
    if operator == "equals":
        return _json_equal(actual, expected)
    if operator == "notEquals":
        return not _json_equal(actual, expected)
    if operator in ("contains", "notContains"):
        if isinstance(actual, str):
            needle = expected if isinstance(expected, str) else str(expected)
            result = needle in actual
        elif isinstance(actual, list):
            result = any(_json_equal(item, expected) for item in actual)
        elif isinstance(actual, dict):
            result = str(expected) in actual
        else:
            result = False
        return result if operator == "contains" else not result
    if operator == "in":
        return any(_json_equal(actual, item) for item in expected or [])
    if operator in ("gt", "lt"):
        if (isinstance(actual, bool) or
                not isinstance(actual, (int, float))):
            return False
        return actual > expected if operator == "gt" else actual < expected
    return False


def _normalize_pr_event(raw):
    if not isinstance(raw, dict):
        raise WorkflowError(
            "PR event must be an object", "bad_pr_event", 400)
    event = str(raw.get("event") or "").strip().lower()
    if event not in PR_EVENTS:
        raise WorkflowError(
            "PR event name is not supported", "bad_pr_event", 400)
    action = str(raw.get("action") or "").strip()
    if action and not PR_WORD_RE.fullmatch(action):
        raise WorkflowError(
            "PR event action is invalid", "bad_pr_event", 400)
    signal = str(raw.get("signal") or "update").strip().lower()
    if signal not in PR_SIGNALS:
        raise WorkflowError(
            "PR event signal is invalid", "bad_pr_event", 400)
    repo = str(raw.get("repo") or "").strip().lower()
    if repo and not PR_REPO_RE.fullmatch(repo):
        raise WorkflowError(
            "PR event repository is invalid", "bad_pr_event", 400)

    numbers_source = []
    if raw.get("prNumber") not in (None, "", 0):
        numbers_source.append(raw.get("prNumber"))
    if isinstance(raw.get("prNumbers"), list):
        numbers_source.extend(raw.get("prNumbers") or [])
    numbers = []
    for item in numbers_source:
        if isinstance(item, bool):
            continue
        try:
            number = int(item)
        except (TypeError, ValueError):
            continue
        if 1 <= number <= 999999999999 and number not in numbers:
            numbers.append(number)
        if len(numbers) >= 20:
            break

    branches = []
    raw_branches = raw.get("branches")
    if isinstance(raw_branches, list):
        for item in raw_branches:
            if not isinstance(item, str):
                continue
            branch = item.strip()
            if branch and PR_BRANCH_RE.fullmatch(branch) and branch not in branches:
                branches.append(branch)
            if len(branches) >= 20:
                break
    if not branches and isinstance(raw.get("branch"), str):
        branch = raw.get("branch").strip()
        if branch and PR_BRANCH_RE.fullmatch(branch):
            branches.append(branch)

    delivery_id = str(raw.get("deliveryId") or "").strip()
    if delivery_id and not PR_DELIVERY_RE.fullmatch(delivery_id):
        raise WorkflowError(
            "PR event deliveryId is invalid", "bad_pr_event", 400)
    fingerprint = str(raw.get("fingerprint") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{16,64}", fingerprint or ""):
        fingerprint = hashlib.sha256(_canonical_json({
            "event": event,
            "action": action,
            "signal": signal,
            "repo": repo,
            "prNumbers": numbers,
            "branches": branches,
        }).encode("utf-8")).hexdigest()[:24]
    return {
        "event": event,
        "action": action,
        "signal": signal,
        "repo": repo,
        "prNumbers": numbers,
        "branches": branches,
        "deliveryId": delivery_id,
        "fingerprint": fingerprint,
    }


def _filter_matches(values, candidate):
    if not values or "*" in values:
        return True
    return candidate in values


def _pr_trigger_matches(trigger, event):
    if not isinstance(trigger, dict) or not trigger.get("enabled"):
        return False
    if not _filter_matches(trigger.get("events") or [], event["event"]):
        return False
    if not _filter_matches(trigger.get("actions") or [], event["action"]):
        return False
    if not _filter_matches(trigger.get("signals") or [], event["signal"]):
        return False
    repositories = trigger.get("repositories") or []
    if not repositories or "*" in repositories:
        pass
    elif event.get("repo") not in repositories:
        return False
    branches = trigger.get("branches") or []
    if branches and "*" not in branches:
        if not any(branch in branches for branch in event.get("branches") or []):
            return False
    return True


class WorkflowsStore:
    """Thread-safe durable workflow definitions, runs, asks, and triggers."""

    def __init__(
        self,
        state_dir,
        max_concurrent_runs=None,
        clock=None,
        agent_probe=None,
    ):
        self.state_dir = Path(state_dir).expanduser().resolve()
        self.file = self.state_dir / STATE_FILENAME
        self.clock = clock or time.time
        self.agent_probe = agent_probe
        if max_concurrent_runs is None:
            max_concurrent_runs = self._global_concurrency_from_env()
        self.max_concurrent_runs = max(
            MIN_GLOBAL_CONCURRENCY,
            min(MAX_GLOBAL_CONCURRENCY, int(max_concurrent_runs)),
        )
        self.lock = threading.RLock()
        self._save_version = 0
        self._active_runs = set()
        self._threads = {}
        self._processes = {}
        self._background_lock = threading.Lock()
        self._background_stop = None
        self._background_thread = None
        self._shutting_down = threading.Event()
        self.data = self._load()

    # --------------------------------------------------------------- storage

    def _empty(self):
        return {
            "version": STATE_VERSION,
            "definitions": [],
            "runs": [],
            "asks": [],
        }

    def _quarantine_corrupt(self):
        try:
            stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime())
            target = self.file.with_name(
                self.file.name + ".corrupt-" + stamp)
            suffix = 1
            while target.exists():
                suffix += 1
                target = self.file.with_name(
                    self.file.name + ".corrupt-" + stamp + "-" + str(suffix))
            os.replace(self.file, target)
            try:
                os.chmod(target, 0o600)
            except OSError:
                pass
            return str(target)
        except OSError:
            return ""

    def _load(self):
        if self.file.exists():
            try:
                os.chmod(self.file, 0o600)
            except OSError:
                pass
            try:
                raw = json.loads(self.file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                self._quarantine_corrupt()
                return self._empty()
            if not isinstance(raw, dict) or raw.get("version") != STATE_VERSION:
                self._quarantine_corrupt()
                return self._empty()
            out = self._empty()
            for item in raw.get("definitions") or []:
                row = _normalize_loaded_definition(item)
                if row:
                    out["definitions"].append(row)
            for item in raw.get("runs") or []:
                row = _normalize_loaded_run(item)
                if row:
                    out["runs"].append(row)
            for item in raw.get("asks") or []:
                row = _normalize_loaded_ask(item)
                if row:
                    out["asks"].append(row)
            return out
        return self._empty()

    def _save(self):
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self.state_dir, 0o700)
        except OSError:
            pass
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(
                self.data, ensure_ascii=False, indent=2, allow_nan=False)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.state_dir), prefix=".workflows-", suffix=".json")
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

    # ------------------------------------------------------------- public data

    def _run_secret_values(self, run):
        return _payload_secret_values((run or {}).get("payload") or {})

    def public_definition(self, definition):
        row = {
            "id": definition.get("id", ""),
            "name": definition.get("name", ""),
            "description": definition.get("description", ""),
            "workspace": definition.get("workspace", ""),
            "maxConcurrency": definition.get(
                "maxConcurrency", DEFAULT_WORKFLOW_CONCURRENCY),
            "timeoutSeconds": definition.get(
                "timeoutSeconds", DEFAULT_RUN_TIMEOUT),
            "everySeconds": definition.get("everySeconds"),
            "scheduleNextAt": definition.get("scheduleNextAt", ""),
            "webhookEnabled": bool(definition.get("webhookEnabled", True)),
            "webhookConfigured": bool(definition.get("webhookToken")),
            "steps": copy.deepcopy(definition.get("steps") or []),
            "prTrigger": copy.deepcopy(
                definition.get("prTrigger") or _empty_pr_trigger()),
            "createdAt": definition.get("createdAt", ""),
            "updatedAt": definition.get("updatedAt", ""),
        }
        return _redact_public_value(row)

    def public_run(self, run, detail=True):
        run = run if isinstance(run, dict) else {}
        secrets_list = self._run_secret_values(run)

        def public_state(state):
            if not isinstance(state, dict):
                return None
            row = {
                "stepId": state.get("stepId", ""),
                "type": state.get("type", ""),
                "name": state.get("name", ""),
                "status": state.get("status", "pending"),
                "attempts": int(state.get("attempts") or 0),
                "startedAt": state.get("startedAt", ""),
                "endedAt": state.get("endedAt", ""),
                "exitCode": state.get("exitCode"),
                "outputTruncated": bool(state.get("outputTruncated")),
                "recoveryCount": int(state.get("recoveryCount") or 0),
                "skipReason": state.get("skipReason", ""),
            }
            error = redact_text(state.get("error", ""), 500, secrets_list)
            if error:
                row["error"] = error
            if detail:
                row["output"] = redact_text(
                    state.get("output", ""), None, secrets_list)
            if isinstance(state.get("children"), list):
                row["children"] = [
                    child for child in (
                        public_state(item) for item in state.get("children") or []
                    ) if child is not None
                ]
            if isinstance(state.get("result"), dict):
                row["result"] = _redact_public_value(
                    copy.deepcopy(state.get("result")), secrets_list)
            return row

        step_states = []
        for state in run.get("stepStates") or []:
            public = public_state(state)
            if public is not None:
                step_states.append(public)
        trigger_raw = run.get("trigger") if isinstance(
            run.get("trigger"), dict) else {}
        trigger = {
            "type": trigger_raw.get("type", "manual"),
            "at": trigger_raw.get("at", ""),
        }
        if trigger_raw.get("scheduledFor"):
            trigger["scheduledFor"] = trigger_raw.get("scheduledFor")
        for key in (
            "event", "action", "signal", "repo", "prNumbers", "branches",
            "deliveryId", "fingerprint",
        ):
            if key in trigger_raw:
                trigger[key] = copy.deepcopy(trigger_raw.get(key))
        row = {
            "id": run.get("id", ""),
            "workflowId": run.get("workflowId", ""),
            "workflowName": run.get("workflowName", ""),
            "status": run.get("status", "queued"),
            "trigger": trigger,
            "payload": copy.deepcopy(run.get("payload") or {}),
            "currentStepIndex": int(run.get("currentStepIndex") or 0),
            "currentStepId": run.get("currentStepId", ""),
            "cancelRequested": bool(run.get("cancelRequested")),
            "partialFailure": bool(run.get("partialFailure", False)),
            "error": redact_text(run.get("error", ""), 500, secrets_list),
            "createdAt": run.get("createdAt", ""),
            "startedAt": run.get("startedAt", ""),
            "updatedAt": run.get("updatedAt", ""),
            "finishedAt": run.get("finishedAt", ""),
            "lastCheckpointAt": run.get("lastCheckpointAt", ""),
            "stepStates": step_states,
        }
        if trigger_raw.get("retryOf"):
            row["retryOf"] = str(trigger_raw.get("retryOf"))
            row["retriedFromStatus"] = str(
                trigger_raw.get("retriedFromStatus") or "")
        return _redact_public_value(row, secrets_list)

    def public_ask(self, ask):
        ask = ask if isinstance(ask, dict) else {}
        run = self._find_run_locked(str(ask.get("runId") or ""))
        secrets_list = self._run_secret_values(run)
        row = {
            "id": ask.get("id", ""),
            "runId": ask.get("runId", ""),
            "workflowId": ask.get("workflowId", ""),
            "workflowName": ask.get("workflowName", ""),
            "stepId": ask.get("stepId", ""),
            "question": ask.get("question", ""),
            "options": copy.deepcopy(ask.get("options") or []),
            "requiredReason": bool(ask.get("requiredReason")),
            "status": ask.get("status", "pending"),
            "answer": ask.get("answer", ""),
            "reason": ask.get("reason", ""),
            "createdAt": ask.get("createdAt", ""),
            "resolvedAt": ask.get("resolvedAt", ""),
            "expiredAt": ask.get("expiredAt", ""),
        }
        return _redact_public_value(row, secrets_list)

    # ------------------------------------------------------------- definitions

    def _find_definition_locked(self, workflow_id):
        return next(
            (row for row in self.data.get("definitions", [])
             if row.get("id") == workflow_id),
            None,
        )

    def _require_definition_locked(self, workflow_id):
        definition = self._find_definition_locked(str(workflow_id or ""))
        if not definition:
            raise WorkflowError("workflow not found", "not_found", 404)
        return definition

    def list_definitions(self):
        with self.lock:
            rows = [
                self.public_definition(row)
                for row in self.data.get("definitions", [])
            ]
        rows.sort(
            key=lambda row: (row.get("updatedAt", ""), row.get("name", ""), row.get("id", "")),
            reverse=True,
        )
        return rows

    def create_definition(self, body):
        fields = _normalize_definition_payload(body)
        now = _iso_from_timestamp(self.clock())
        definition = dict(fields)
        definition.update({
            "id": "wf-" + secrets.token_hex(6),
            "webhookToken": secrets.token_hex(WEBHOOK_TOKEN_LENGTH // 2),
            "webhookEnabled": True,
            "scheduleNextAt": "",
            "createdAt": now,
            "updatedAt": now,
        })
        if definition.get("everySeconds"):
            definition["scheduleNextAt"] = _iso_from_timestamp(
                self.clock() + float(definition["everySeconds"]))
        with self.lock:
            self.data["definitions"].append(definition)
            self._save()
            return self.public_definition(definition)

    def update_definition(self, workflow_id, body):
        with self.lock:
            existing = self._require_definition_locked(workflow_id)
            fields = _normalize_definition_payload(body, existing=existing)
            now = _iso_from_timestamp(self.clock())
            old_every = existing.get("everySeconds")
            existing.update(fields)
            if existing.get("everySeconds") != old_every:
                if existing.get("everySeconds"):
                    existing["scheduleNextAt"] = _iso_from_timestamp(
                        self.clock() + float(existing["everySeconds"]))
                else:
                    existing["scheduleNextAt"] = ""
            existing["updatedAt"] = now
            self._save()
            return self.public_definition(existing)

    def delete_definition(self, workflow_id):
        with self.lock:
            existing = self._require_definition_locked(workflow_id)
            active = [
                run for run in self.data.get("runs", [])
                if run.get("workflowId") == workflow_id
                and run.get("status") in ACTIVE_RUN_STATUSES
            ]
            if active:
                raise WorkflowError(
                    "workflow has active runs", "workflow_active", 409)
            self.data["definitions"] = [
                row for row in self.data.get("definitions", [])
                if row.get("id") != workflow_id
            ]
            self._save()
            return existing.get("id", "")

    def get_webhook_token(self, workflow_id):
        with self.lock:
            definition = self._require_definition_locked(workflow_id)
            token = str(definition.get("webhookToken") or "")
            if not WEBHOOK_TOKEN_RE.fullmatch(token):
                token = secrets.token_hex(WEBHOOK_TOKEN_LENGTH // 2)
                definition["webhookToken"] = token
                definition["updatedAt"] = _iso_from_timestamp(self.clock())
                self._save()
            return {
                "configured": True,
                "token": token,
                "webhookEnabled": bool(
                    definition.get("webhookEnabled", True)),
            }

    def rotate_webhook_token(self, workflow_id):
        with self.lock:
            definition = self._require_definition_locked(workflow_id)
            now = _iso_from_timestamp(self.clock())
            token = secrets.token_hex(WEBHOOK_TOKEN_LENGTH // 2)
            definition["webhookToken"] = token
            definition["updatedAt"] = now
            self._save()
            return {
                "configured": True,
                "token": token,
                "rotatedAt": now,
                "webhookEnabled": bool(
                    definition.get("webhookEnabled", True)),
            }

    # ------------------------------------------------------------------- runs

    def _find_run_locked(self, run_id):
        return next(
            (row for row in self.data.get("runs", [])
             if row.get("id") == run_id),
            None,
        )

    def _require_run_locked(self, run_id):
        run = self._find_run_locked(str(run_id or ""))
        if not run:
            raise WorkflowError("workflow run not found", "not_found", 404)
        return run

    def _find_ask_locked(self, run_id, step_id):
        return next(
            (
                row for row in self.data.get("asks", [])
                if row.get("runId") == run_id
                and row.get("stepId") == step_id
                and row.get("status") != "cancelled"
                and row.get("status") != "expired"
            ),
            None,
        )

    def _create_run_locked(
        self,
        definition,
        trigger_type,
        payload,
        idempotency_key="",
        dedupe_key="",
        scheduled_for="",
        trigger_extra=None,
    ):
        if dedupe_key:
            existing = next(
                (run for run in self.data.get("runs", [])
                 if run.get("dedupeKey") == dedupe_key),
                None,
            )
            if existing:
                return existing, False
        now = _iso_from_timestamp(self.clock())
        steps = copy.deepcopy(definition.get("steps") or [])
        step_states = [_new_step_state(step) for step in steps]
        trigger = {"type": trigger_type, "at": now}
        if scheduled_for:
            trigger["scheduledFor"] = scheduled_for
        if isinstance(trigger_extra, dict):
            trigger.update(copy.deepcopy(trigger_extra))
        run = {
            "id": "wr-" + secrets.token_hex(6),
            "workflowId": definition.get("id", ""),
            "workflowName": definition.get("name", ""),
            "status": "queued",
            "trigger": trigger,
            "payload": payload,
            "idempotencyKey": idempotency_key,
            "dedupeKey": dedupe_key,
            "steps": steps,
            "stepStates": step_states,
            "workspace": definition.get("workspace", ""),
            "timeoutSeconds": definition.get(
                "timeoutSeconds", DEFAULT_RUN_TIMEOUT),
            "maxConcurrency": definition.get(
                "maxConcurrency", DEFAULT_WORKFLOW_CONCURRENCY),
            "currentStepIndex": 0,
            "currentStepId": step_states[0].get("stepId", "") if step_states else "",
            "cancelRequested": False,
            "partialFailure": False,
            "error": "",
            "createdAt": now,
            "startedAt": "",
            "updatedAt": now,
            "finishedAt": "",
            "lastCheckpointAt": now,
        }
        self.data.setdefault("runs", []).append(run)
        if len(self.data["runs"]) > MAX_RUNS:
            terminal = [
                row for row in self.data["runs"]
                if row.get("status") in TERMINAL_RUN_STATUSES
            ]
            excess = len(self.data["runs"]) - MAX_RUNS
            drop_ids = {row.get("id") for row in terminal[:excess]}
            if drop_ids:
                self.data["runs"] = [
                    row for row in self.data["runs"]
                    if row.get("id") not in drop_ids
                ]
        return run, True

    def start_workflow(self, workflow_id, body=None, idempotency_key=""):
        body = body if isinstance(body, dict) else {}
        key = _normalize_idempotency_key(
            idempotency_key if idempotency_key else body.get("idempotencyKey"))
        payload = _normalize_payload(body.get("payload"))
        with self.lock:
            definition = self._require_definition_locked(workflow_id)
            dedupe_key = (
                "manual:%s:%s" % (definition["id"], key) if key else "")
            run, created = self._create_run_locked(
                definition,
                "manual",
                payload,
                idempotency_key=key,
                dedupe_key=dedupe_key,
            )
            if created:
                self._save()
            self._schedule_locked()
            return self.public_run(run, detail=True), created

    def list_runs(self, workflow_id="", status="", limit=100):
        limit = _bounded_int(limit, "limit", 100, 1, 500)
        if workflow_id and not WORKFLOW_ID_RE.fullmatch(str(workflow_id)):
            raise WorkflowError(
                "workflowId is invalid", "bad_workflow_id", 400)
        if status and status not in ACTIVE_RUN_STATUSES | TERMINAL_RUN_STATUSES:
            raise WorkflowError("status is invalid", "bad_status", 400)
        with self.lock:
            rows = [
                self.public_run(row, detail=False)
                for row in self.data.get("runs", [])
                if (not workflow_id or row.get("workflowId") == workflow_id)
                and (not status or row.get("status") == status)
            ]
        rows.sort(
            key=lambda row: (row.get("createdAt", ""), row.get("id", "")),
            reverse=True,
        )
        return rows[:limit]

    def get_run(self, run_id):
        with self.lock:
            return self.public_run(self._require_run_locked(run_id), detail=True)

    def cancel_run(self, run_id):
        procs = []
        with self.lock:
            run = self._require_run_locked(run_id)
            if run.get("status") in TERMINAL_RUN_STATUSES:
                return self.public_run(run, detail=True)
            now = _iso_from_timestamp(self.clock())
            run["cancelRequested"] = True
            run["status"] = "cancelled"
            run["finishedAt"] = now
            run["updatedAt"] = now
            for ask in self.data.get("asks", []):
                if ask.get("runId") == run_id and ask.get("status") == "pending":
                    ask["status"] = "cancelled"
                    ask["resolvedAt"] = now
            for key, proc in list(self._processes.items()):
                if key == run_id or key.startswith(run_id + ":"):
                    procs.append(proc)
            self._save()
        for proc in procs:
            _terminate_process(proc)
        with self.lock:
            return self.public_run(run, detail=True)

    def retry_run(self, run_id, body=None, idempotency_key=""):
        body = body if isinstance(body, dict) else {}
        key = _normalize_idempotency_key(
            idempotency_key if idempotency_key else body.get("idempotencyKey"))
        with self.lock:
            original = self._require_run_locked(run_id)
            original_status = original.get("status")
            if original_status in ACTIVE_RUN_STATUSES:
                raise WorkflowError(
                    "workflow run is still active; cancel it before retrying",
                    "run_not_terminal",
                    409,
                )
            if original_status == "succeeded":
                raise WorkflowError(
                    "succeeded workflow runs do not need a retry",
                    "run_not_retryable",
                    409,
                )
            if original_status not in TERMINAL_RUN_STATUSES:
                raise WorkflowError(
                    "workflow run cannot be retried",
                    "run_not_retryable",
                    409,
                )
            definition = self._require_definition_locked(
                original.get("workflowId") or "")
            payload = copy.deepcopy(original.get("payload") or {})
            dedupe_key = (
                "retry:%s:%s" % (run_id, key) if key else "")
            run, created = self._create_run_locked(
                definition,
                "retry",
                payload,
                idempotency_key=key,
                dedupe_key=dedupe_key,
                trigger_extra={
                    "retryOf": run_id,
                    "retriedFromStatus": original_status,
                },
            )
            if created:
                self._save()
            self._schedule_locked()
            return self.public_run(run, detail=True), created

    def run_action(self, run_id, action, body=None, idempotency_key=""):
        """Dispatch POST /workflows/runs/<id>/<action> (cancel or retry)."""
        if action == "retry":
            run, created = self.retry_run(
                run_id, body or {}, idempotency_key=idempotency_key)
            payload = {"run": run}
            if not created:
                payload["existing"] = True
            return payload, (201 if created else 200)
        return {"run": self.cancel_run(run_id)}, 200

    def _processes_for_run_locked(self, run_id):
        return [
            proc for key, proc in list(self._processes.items())
            if key == run_id or key.startswith(str(run_id) + ":")
        ]

    # ------------------------------------------------------------------- asks

    def list_asks(self, status="pending", workflow_id=""):
        status = str(status or "pending").strip().lower()
        if status != "all" and status not in ASK_STATUSES:
            raise WorkflowError("status is invalid", "bad_status", 400)
        if workflow_id and not WORKFLOW_ID_RE.fullmatch(str(workflow_id)):
            raise WorkflowError(
                "workflowId is invalid", "bad_workflow_id", 400)
        with self.lock:
            rows = [
                self.public_ask(row)
                for row in self.data.get("asks", [])
                if (status == "all" or row.get("status") == status)
                and (not workflow_id or row.get("workflowId") == workflow_id)
            ]
        rows.sort(
            key=lambda row: (row.get("createdAt", ""), row.get("id", "")),
            reverse=True,
        )
        return rows

    def resolve_ask(self, run_id, step_id, body):
        body = body if isinstance(body, dict) else {}
        answer_raw = body.get("answer")
        if not isinstance(answer_raw, str):
            raise WorkflowError("answer is required", "bad_answer", 400)
        answer = answer_raw.strip()
        if not answer or len(answer) > MAX_ANSWER or "\x00" in answer:
            raise WorkflowError("answer is required", "bad_answer", 400)
        reason_raw = body.get("reason", "")
        if reason_raw is None:
            reason_raw = ""
        if not isinstance(reason_raw, str):
            raise WorkflowError("reason must be a string", "bad_reason", 400)
        reason = reason_raw.strip()
        if len(reason) > MAX_REASON or "\x00" in reason:
            raise WorkflowError("reason is too long", "bad_reason", 400)
        with self.lock:
            run = self._require_run_locked(run_id)
            ask = next(
                (
                    row for row in self.data.get("asks", [])
                    if row.get("runId") == run_id
                    and row.get("stepId") == step_id
                ),
                None,
            )
            if not ask:
                raise WorkflowError(
                    "ask not found", "ask_not_found", 404)
            if ask.get("status") != "pending":
                raise WorkflowError(
                    "ask is no longer pending", "ask_not_pending", 409)
            if ask.get("requiredReason") and not reason:
                raise WorkflowError(
                    "reason is required", "reason_required", 400)
            if run.get("status") in TERMINAL_RUN_STATUSES:
                raise WorkflowError(
                    "workflow run is not active", "run_not_active", 409)
            now = _iso_from_timestamp(self.clock())
            ask["status"] = "resolved"
            ask["answer"] = answer
            ask["reason"] = reason
            ask["resolvedAt"] = now
            run["status"] = "queued"
            run["updatedAt"] = now
            run["lastCheckpointAt"] = now
            self._save()
            self._schedule_locked()
            return self.public_ask(ask), self.public_run(run, detail=True)

    # --------------------------------------------------------------- triggers

    def trigger_webhook(self, token, body=None, idempotency_key=""):
        token = str(token or "")
        if not WEBHOOK_TOKEN_RE.fullmatch(token):
            raise WorkflowError(
                "invalid webhook token", "invalid_webhook", 404)
        body = body if isinstance(body, dict) else {}
        if "payload" in body and isinstance(body.get("payload"), dict) and (
                set(body.keys()) <= {"payload", "idempotencyKey"}):
            payload_raw = body.get("payload")
        else:
            payload_raw = {
                key: value for key, value in body.items()
                if key != "idempotencyKey"
            }
        key_raw = idempotency_key or body.get("idempotencyKey", "")
        key = _normalize_idempotency_key(key_raw)
        payload = _normalize_payload(payload_raw)
        with self.lock:
            definition = None
            for row in self.data.get("definitions", []):
                stored = str(row.get("webhookToken") or "")
                if stored and hmac.compare_digest(stored, token):
                    definition = row
                    break
            if not definition or not definition.get("webhookEnabled", True):
                raise WorkflowError(
                    "invalid webhook token", "invalid_webhook", 404)
            dedupe_key = (
                "webhook:%s:%s" % (definition["id"], key) if key else "")
            run, created = self._create_run_locked(
                definition,
                "webhook",
                payload,
                idempotency_key=key,
                dedupe_key=dedupe_key,
            )
            if created:
                self._save()
            self._schedule_locked()
            return self.public_run(run, detail=True), created

    def trigger_pr_event(self, event):
        normalized = _normalize_pr_event(event)
        event_key = (
            "delivery:" + normalized["deliveryId"]
            if normalized.get("deliveryId")
            else "event:" + normalized["fingerprint"]
        )
        pr_payload = {
            "event": normalized["event"],
            "action": normalized["action"],
            "signal": normalized["signal"],
            "repo": normalized["repo"],
            "number": normalized["prNumbers"][0]
            if normalized["prNumbers"] else 0,
            "numbers": copy.deepcopy(normalized["prNumbers"]),
            "branch": normalized["branches"][0]
            if normalized["branches"] else "",
            "branches": copy.deepcopy(normalized["branches"]),
            "deliveryId": normalized["deliveryId"],
            "fingerprint": normalized["fingerprint"],
        }
        payload = _normalize_payload({"pr": pr_payload})
        trigger_extra = {
            "event": normalized["event"],
            "action": normalized["action"],
            "signal": normalized["signal"],
            "repo": normalized["repo"],
            "prNumbers": copy.deepcopy(normalized["prNumbers"]),
            "branches": copy.deepcopy(normalized["branches"]),
            "deliveryId": normalized["deliveryId"],
            "fingerprint": normalized["fingerprint"],
        }
        matched = 0
        created_count = 0
        rows = []
        with self.lock:
            for definition in self.data.get("definitions", []):
                trigger = definition.get("prTrigger") or _empty_pr_trigger()
                if not _pr_trigger_matches(trigger, normalized):
                    continue
                matched += 1
                dedupe_key = "pr:%s:%s" % (definition.get("id", ""), event_key)
                run, created = self._create_run_locked(
                    definition,
                    "pr",
                    payload,
                    dedupe_key=dedupe_key,
                    trigger_extra=trigger_extra,
                )
                if created:
                    created_count += 1
                rows.append({
                    "workflowId": definition.get("id", ""),
                    "run": self.public_run(run, detail=True),
                    "created": created,
                })
            if created_count:
                self._save()
            if matched:
                self._schedule_locked()
        return {
            "matched": matched,
            "created": created_count,
            "existing": matched - created_count,
            "runs": rows,
        }

    def tick(self):
        """Advance due schedules, enforce deadlines, and fill concurrency slots."""
        now_ts = float(self.clock())
        now_iso = _iso_from_timestamp(now_ts)
        changed = False
        with self.lock:
            if self._shutting_down.is_set():
                return
            for definition in self.data.get("definitions", []):
                every = definition.get("everySeconds")
                if not every:
                    continue
                every = float(every)
                next_ts = _parse_timestamp(definition.get("scheduleNextAt"))
                if next_ts is None:
                    base = _parse_timestamp(
                        definition.get("updatedAt") or
                        definition.get("createdAt")) or now_ts
                    next_ts = base + every
                    definition["scheduleNextAt"] = _iso_from_timestamp(next_ts)
                    changed = True
                if next_ts > now_ts:
                    continue
                scheduled_for = _iso_from_timestamp(next_ts)
                missed = int((now_ts - next_ts) // every) + 1
                definition["scheduleNextAt"] = _iso_from_timestamp(
                    next_ts + missed * every)
                definition["updatedAt"] = now_iso
                dedupe_key = "schedule:%s:%.6f" % (
                    definition.get("id", ""), next_ts)
                _run, created = self._create_run_locked(
                    definition,
                    "schedule",
                    {"scheduledFor": scheduled_for},
                    dedupe_key=dedupe_key,
                    scheduled_for=scheduled_for,
                )
                changed = True

            for run in self.data.get("runs", []):
                if run.get("status") not in ACTIVE_RUN_STATUSES:
                    continue
                if self._run_deadline_expired_locked(run, now_ts):
                    self._mark_run_timeout_locked(run, now_iso, "run_timeout")
                    changed = True
                    continue
                if run.get("status") == "waiting_ask":
                    ask = next(
                        (
                            row for row in self.data.get("asks", [])
                            if row.get("runId") == run.get("id")
                            and row.get("status") == "pending"
                        ),
                        None,
                    )
                    step_def = self._step_definition(run, ask.get("stepId")) if ask else None
                    step_timeout = (
                        float(step_def["timeoutSeconds"])
                        if step_def and step_def.get("timeoutSeconds") is not None
                        else None
                    )
                    created_ts = _parse_timestamp(
                        (ask or {}).get("createdAt") or run.get("updatedAt")) or now_ts
                    if step_timeout is not None and now_ts - created_ts > step_timeout:
                        self._mark_run_timeout_locked(
                            run, now_iso, "ask_timeout")
                        changed = True

            if changed:
                self._save()
            self._schedule_locked()

    # --------------------------------------------------------------- recovery

    def recover_runs(self):
        """Reconcile persisted active runs after a bridge restart."""
        changed = False
        recovered = 0
        with self.lock:
            for run in self.data.get("runs", []):
                if run.get("status") not in ("queued", "running"):
                    continue
                run["status"] = "queued"
                run_failed = False
                for index, state in enumerate(run.get("stepStates", [])):
                    if state.get("status") != "running":
                        continue
                    step = self._step_definition(run, state.get("stepId"))
                    now = _iso_from_timestamp(self.clock())
                    if (step or {}).get("type") == "parallel":
                        child_defs = {
                            child.get("id"): child
                            for child in (step or {}).get("steps") or []
                        }
                        exhausted = False
                        interrupted_child = False
                        for child_state in state.get("children") or []:
                            if child_state.get("status") != "running":
                                continue
                            child_step = child_defs.get(
                                child_state.get("stepId"))
                            max_retries = int(
                                (child_step or {}).get("maxRetries") or 0)
                            attempts = int(
                                child_state.get("attempts") or 0)
                            if attempts >= 1 + max_retries:
                                child_state["status"] = "failed"
                                child_state["endedAt"] = now
                                child_state["error"] = (
                                    "step_interrupted: retry budget "
                                    "exhausted after restart")
                                exhausted = True
                            else:
                                child_state["status"] = "pending"
                                child_state["error"] = (
                                    "interrupted; queued for safe retry")
                                child_state["recoveryCount"] = int(
                                    child_state.get("recoveryCount") or 0
                                ) + 1
                                interrupted_child = True
                                recovered += 1
                        if exhausted:
                            state["status"] = "failed"
                            state["endedAt"] = now
                            state["error"] = (
                                "step_interrupted: parallel child retry "
                                "budget exhausted after restart")
                            if not self._route_after_step_locked(
                                    run, index, False, now):
                                run["status"] = "failed"
                                run["error"] = state["error"]
                                run["finishedAt"] = now
                                run["updatedAt"] = now
                                run_failed = True
                        else:
                            state["status"] = "pending"
                            state["error"] = (
                                "interrupted; queued for safe retry")
                            state["recoveryCount"] = int(
                                state.get("recoveryCount") or 0) + 1
                            if interrupted_child:
                                run["lastCheckpointAt"] = now
                            run["updatedAt"] = now
                        if run_failed:
                            break
                        continue

                    max_retries = int((step or {}).get("maxRetries") or 0)
                    attempts = int(state.get("attempts") or 0)
                    if attempts >= 1 + max_retries:
                        state["status"] = "failed"
                        state["endedAt"] = now
                        state["error"] = (
                            "step_interrupted: retry budget exhausted after restart")
                        if not self._route_after_step_locked(
                                run, index, False, now):
                            run["status"] = "failed"
                            run["error"] = state["error"]
                            run["finishedAt"] = now
                            run["updatedAt"] = now
                            run_failed = True
                            break
                    else:
                        state["status"] = "pending"
                        state["error"] = "interrupted; queued for safe retry"
                        state["recoveryCount"] = int(
                            state.get("recoveryCount") or 0) + 1
                        run["lastCheckpointAt"] = now
                        run["updatedAt"] = now
                        recovered += 1
                if not run_failed and self._state_tree_has_failure(
                        run.get("stepStates") or []):
                    run["partialFailure"] = True
                run.setdefault("trigger", {"type": "manual", "at": run.get("createdAt", "")})
                changed = True
            if changed:
                self._save()
            self._schedule_locked()
        return recovered

    # ----------------------------------------------------------- background

    def autotick_enabled_from_env(self):
        raw = str(os.environ.get("AO_WORKFLOWS_AUTOTICK") or "").strip().lower()
        return raw not in DISABLED_VALUES

    def tick_interval_from_env(self):
        raw = str(os.environ.get("AO_WORKFLOWS_TICK_INTERVAL") or "").strip()
        if not raw:
            return DEFAULT_TICK_INTERVAL
        try:
            value = float(raw)
        except ValueError:
            return DEFAULT_TICK_INTERVAL
        return max(MIN_TICK_INTERVAL, min(MAX_TICK_INTERVAL, value))

    def _global_concurrency_from_env(self):
        raw = str(os.environ.get("AO_WORKFLOW_MAX_CONCURRENCY") or "").strip()
        if not raw:
            return DEFAULT_GLOBAL_CONCURRENCY
        try:
            value = int(raw)
        except ValueError:
            return DEFAULT_GLOBAL_CONCURRENCY
        return max(MIN_GLOBAL_CONCURRENCY, min(MAX_GLOBAL_CONCURRENCY, value))

    def _background_loop(self, stop_event, interval):
        while not stop_event.is_set():
            try:
                self.tick()
            except Exception:
                pass
            if stop_event.wait(interval):
                break

    def start_background(self, interval=None):
        if interval is None and not self.autotick_enabled_from_env():
            return None
        if interval is None:
            interval = self.tick_interval_from_env()
        interval = max(
            MIN_TICK_INTERVAL, min(MAX_TICK_INTERVAL, float(interval)))
        with self._background_lock:
            if (self._background_thread and
                    self._background_thread.is_alive()):
                return self._background_thread
            self._shutting_down.clear()
            stop_event = threading.Event()
            thread = threading.Thread(
                target=self._background_loop,
                args=(stop_event, interval),
                name="ao-workflows-tick",
                daemon=True,
            )
            self._background_stop = stop_event
            self._background_thread = thread
            thread.start()
            return thread

    def stop_background(self, timeout=3.0):
        with self._background_lock:
            stop_event = self._background_stop
            bg_thread = self._background_thread
        self._shutting_down.set()
        if stop_event is not None:
            stop_event.set()
        with self.lock:
            procs = list(self._processes.values())
            threads = list(self._threads.values())
        for proc in procs:
            _terminate_process(proc)
        current = threading.current_thread()
        if bg_thread is not None and bg_thread.is_alive() and bg_thread is not current:
            bg_thread.join(timeout=max(0.0, float(timeout)))
        deadline = time.monotonic() + max(0.0, float(timeout))
        for thread in threads:
            if thread is current or not thread.is_alive():
                continue
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            thread.join(timeout=remaining)
        with self._background_lock:
            if self._background_thread is bg_thread:
                self._background_thread = None
                self._background_stop = None

    # ------------------------------------------------------------ scheduling

    def _active_for_workflow_locked(self, workflow_id):
        count = 0
        for run_id in self._active_runs:
            run = self._find_run_locked(run_id)
            if run and run.get("workflowId") == workflow_id:
                count += 1
        return count

    def _workflow_concurrency_locked(self, run):
        definition = self._find_definition_locked(run.get("workflowId"))
        value = (
            (definition or {}).get("maxConcurrency")
            or run.get("maxConcurrency")
            or DEFAULT_WORKFLOW_CONCURRENCY
        )
        return max(
            MIN_WORKFLOW_CONCURRENCY,
            min(MAX_WORKFLOW_CONCURRENCY, int(value)),
        )

    def _schedule_locked(self):
        if self._shutting_down.is_set():
            return
        queued = [
            run for run in self.data.get("runs", [])
            if run.get("status") == "queued" and run.get("id")
        ]
        if not queued:
            return
        queued.sort(key=lambda row: (row.get("createdAt", ""), row.get("id", "")))
        for run in queued:
            if len(self._active_runs) >= self.max_concurrent_runs:
                break
            run_id = run.get("id")
            if run_id in self._active_runs:
                continue
            if (self._active_for_workflow_locked(run.get("workflowId")) >=
                    self._workflow_concurrency_locked(run)):
                continue
            thread = threading.Thread(
                target=self._run_worker,
                args=(run_id,),
                name="ao-workflow-" + run_id[-6:],
                daemon=True,
            )
            self._active_runs.add(run_id)
            self._threads[run_id] = thread
            thread.start()

    def _step_definition(self, run, step_id):
        return next(
            (
                step for step in run.get("steps") or []
                if step.get("id") == step_id
            ),
            None,
        )

    def _run_deadline_expired_locked(self, run, now_ts=None):
        now_ts = float(self.clock()) if now_ts is None else float(now_ts)
        start = _parse_timestamp(run.get("startedAt") or run.get("createdAt"))
        if start is None:
            return False
        timeout = float(run.get("timeoutSeconds") or DEFAULT_RUN_TIMEOUT)
        return now_ts - start > timeout

    def _mark_run_timeout_locked(self, run, now, reason):
        run["status"] = "timed_out"
        run["cancelRequested"] = True
        run["error"] = redact_text(reason, 300)
        run["finishedAt"] = now
        run["updatedAt"] = now

        def mark_state(state):
            if not isinstance(state, dict):
                return
            if state.get("status") in ("running", "waiting_ask", "retrying"):
                state["status"] = "failed"
                state["endedAt"] = now
                state["error"] = redact_text(reason, 300)
            for child in state.get("children") or []:
                mark_state(child)

        for state in run.get("stepStates", []):
            mark_state(state)
        for ask in self.data.get("asks", []):
            if ask.get("runId") == run.get("id") and ask.get("status") == "pending":
                ask["status"] = "expired"
                ask["expiredAt"] = now
        for proc in self._processes_for_run_locked(run.get("id")):
            _terminate_process(proc)

    # -------------------------------------------------------------- execution

    def _step_index_for_id(self, run, step_id):
        for index, step in enumerate(run.get("steps") or []):
            if step.get("id") == step_id:
                return index
        return -1

    def _mark_skipped_range_locked(self, run, start, end, reason, now):
        states = run.get("stepStates") or []
        for index in range(max(0, start), min(len(states), end)):
            state = states[index]
            if state.get("status") in ("pending", "retrying"):
                state["status"] = "skipped"
                state["skipReason"] = reason
                state["startedAt"] = state.get("startedAt") or now
                state["endedAt"] = now
                state["error"] = ""

    def _state_tree_has_failure(self, states):
        for state in states or []:
            if not isinstance(state, dict):
                continue
            if state.get("status") == "failed":
                return True
            if self._state_tree_has_failure(state.get("children") or []):
                return True
        return False

    def _route_after_step_locked(self, run, index, ok, now):
        step = (run.get("steps") or [])[index]
        if not ok:
            target = step.get("onFailure")
            if not target or target == "end":
                return False
            target_index = self._step_index_for_id(run, target)
            if target_index < 0:
                return False
            if target_index > index + 1:
                self._mark_skipped_range_locked(
                    run, index + 1, target_index, "branch_not_taken", now)
            run["currentStepIndex"] = target_index
            run["currentStepId"] = target
            run["partialFailure"] = True
            return True

        next_target = step.get("next")
        if next_target == "end":
            self._mark_skipped_range_locked(
                run, index + 1, len(run.get("steps") or []),
                "branch_not_taken", now)
            run["currentStepIndex"] = len(run.get("steps") or [])
            run["currentStepId"] = ""
            return True
        if next_target:
            target_index = self._step_index_for_id(run, next_target)
            if target_index < 0:
                return False
            if target_index > index + 1:
                self._mark_skipped_range_locked(
                    run, index + 1, target_index, "branch_not_taken", now)
            run["currentStepIndex"] = target_index
            run["currentStepId"] = next_target
            return True
        run["currentStepIndex"] = index + 1
        run["currentStepId"] = ""
        return True

    def _next_step_index(self, run):
        states = run.get("stepStates") or []
        start = int(run.get("currentStepIndex") or 0)
        start = max(0, min(len(states), start))
        for index in range(start, len(states)):
            state = states[index]
            if state.get("status") not in TERMINAL_STEP_STATUSES:
                return index
        return len(states)

    def _run_worker(self, run_id):
        try:
            while True:
                with self.lock:
                    if self._shutting_down.is_set():
                        return
                    run = self._find_run_locked(run_id)
                    if not run or run.get("status") not in ("queued", "running"):
                        return
                    if run.get("cancelRequested"):
                        if run.get("status") not in TERMINAL_RUN_STATUSES:
                            now = _iso_from_timestamp(self.clock())
                            run["status"] = "cancelled"
                            run["finishedAt"] = now
                            run["updatedAt"] = now
                            self._save()
                        return
                    if self._run_deadline_expired_locked(run):
                        self._mark_run_timeout_locked(
                            run, _iso_from_timestamp(self.clock()), "run_timeout")
                        self._save()
                        return
                    now = _iso_from_timestamp(self.clock())
                    if not run.get("startedAt"):
                        run["startedAt"] = now
                    run["status"] = "running"
                    run["updatedAt"] = now
                    index = self._next_step_index(run)
                    if index >= len(run.get("steps") or []):
                        self._mark_skipped_range_locked(
                            run,
                            int(run.get("currentStepIndex") or 0),
                            len(run.get("steps") or []),
                            "branch_not_taken",
                            now,
                        )
                        run["partialFailure"] = self._state_tree_has_failure(
                            run.get("stepStates") or [])
                        run["status"] = "succeeded"
                        run["finishedAt"] = now
                        run["lastCheckpointAt"] = now
                        self._save()
                        return
                    step = run["steps"][index]
                    state = run["stepStates"][index]
                    run["currentStepIndex"] = index
                    run["currentStepId"] = step.get("id", "")
                    if state.get("status") in TERMINAL_STEP_STATUSES:
                        continue
                    if not _evaluate_when(step, run):
                        state["status"] = "skipped"
                        state["skipReason"] = "when_false"
                        state["startedAt"] = state.get("startedAt") or now
                        state["endedAt"] = now
                        state["error"] = ""
                        self._route_after_step_locked(
                            run, index, True, now)
                        run["updatedAt"] = now
                        run["lastCheckpointAt"] = now
                        self._save()
                        continue
                    if step.get("type") == "ask":
                        next_action = self._prepare_ask_locked(run, step, state, now)
                        if next_action == "continue":
                            self._route_after_step_locked(
                                run, index, True, now)
                            run["updatedAt"] = now
                            run["lastCheckpointAt"] = now
                            self._save()
                            continue
                        return
                    if self._shutting_down.is_set():
                        return
                    state["status"] = "running"
                    state["attempts"] = int(state.get("attempts") or 0) + 1
                    state["startedAt"] = now
                    state["endedAt"] = ""
                    state["error"] = ""
                    state["outputTruncated"] = False
                    attempts = state["attempts"]
                    run["lastCheckpointAt"] = now
                    run["updatedAt"] = now
                    self._save()
                    step_copy = copy.deepcopy(step)
                    run_copy = {
                        "id": run.get("id", ""),
                        "workflowId": run.get("workflowId", ""),
                        "workflowName": run.get("workflowName", ""),
                        "payload": copy.deepcopy(run.get("payload") or {}),
                        "workspace": run.get("workspace", ""),
                        "timeoutSeconds": run.get("timeoutSeconds", DEFAULT_RUN_TIMEOUT),
                        "startedAt": run.get("startedAt", ""),
                        "createdAt": run.get("createdAt", ""),
                        "stepStates": copy.deepcopy(run.get("stepStates") or []),
                        "trigger": copy.deepcopy(run.get("trigger") or {}),
                    }
                    variables = _template_variables(run_copy)
                if step_copy.get("type") == "parallel":
                    result = self._execute_parallel_step(
                        run_id,
                        index,
                        step_copy,
                        run_copy,
                        variables,
                        attempts,
                    )
                else:
                    result = self._execute_step(
                        run_copy, step_copy, variables, attempts)
                with self.lock:
                    run = self._find_run_locked(run_id)
                    if not run:
                        return
                    if self._shutting_down.is_set():
                        return
                    if run.get("status") != "running" or run.get("cancelRequested"):
                        if run.get("status") not in TERMINAL_RUN_STATUSES:
                            now = _iso_from_timestamp(self.clock())
                            run["status"] = "cancelled"
                            run["finishedAt"] = now
                            run["updatedAt"] = now
                            self._save()
                        return
                    state = run["stepStates"][index]
                    now = _iso_from_timestamp(self.clock())
                    state["endedAt"] = now
                    state["exitCode"] = result.get("exitCode")
                    state["outputTruncated"] = bool(
                        result.get("outputTruncated"))
                    if isinstance(result.get("result"), dict):
                        state["result"] = copy.deepcopy(result["result"])
                    run["updatedAt"] = now
                    run["lastCheckpointAt"] = now
                    if result.get("ok"):
                        state["status"] = "succeeded"
                        state["output"] = result.get("output", "")
                        state["error"] = ""
                        self._route_after_step_locked(
                            run, index, True, now)
                        run["partialFailure"] = self._state_tree_has_failure(
                            run.get("stepStates") or [])
                        self._save()
                        continue
                    kind = result.get("kind") or "failed"
                    error = redact_text(
                        result.get("error") or kind, 500,
                        self._extra_secrets_for_run(run))
                    if result.get("output"):
                        state["output"] = result.get("output", "")
                    state["error"] = error
                    if kind == "run_timeout":
                        state["status"] = "failed"
                        run["status"] = "timed_out"
                        run["cancelRequested"] = True
                        run["error"] = error or "run_timeout"
                        run["finishedAt"] = now
                        self._save()
                        return
                    max_retries = int(step_copy.get("maxRetries") or 0)
                    if attempts <= max_retries and kind != "cancelled":
                        state["status"] = "retrying"
                        self._save()
                        continue
                    state["status"] = "failed"
                    if self._route_after_step_locked(
                            run, index, False, now):
                        self._save()
                        continue
                    run["status"] = "failed"
                    run["error"] = error or "step_failed"
                    run["finishedAt"] = now
                    self._save()
                    return
        finally:
            with self.lock:
                self._active_runs.discard(run_id)
                current = threading.current_thread()
                if self._threads.get(run_id) is current:
                    self._threads.pop(run_id, None)
                if not self._shutting_down.is_set():
                    self._schedule_locked()

    def _execute_parallel_child(
        self,
        run_id,
        parent_index,
        parent_step,
        child_step,
        variables,
        cancel_event,
        deadline_ts,
    ):
        child_id = child_step.get("id", "")
        process_key = run_id + ":parallel:" + child_id
        max_retries = int(child_step.get("maxRetries") or 0)
        attempts = 0
        while True:
            if cancel_event.is_set() or self._shutting_down.is_set():
                with self.lock:
                    run = self._find_run_locked(run_id)
                    if not run or parent_index >= len(
                            run.get("stepStates") or []):
                        return "cancelled"
                    child_state = _find_step_state(
                        (run.get("stepStates") or [])[parent_index].get(
                            "children") or [],
                        child_id,
                    )
                    if child_state and child_state.get("status") not in (
                            "succeeded", "skipped", "failed"):
                        now = _iso_from_timestamp(self.clock())
                        child_state["status"] = "cancelled"
                        child_state["endedAt"] = now
                        child_state["error"] = "parallel_cancelled"
                        self._save()
                return "cancelled"
            with self.lock:
                run = self._find_run_locked(run_id)
                if not run or run.get("status") != "running":
                    return "cancelled"
                child_state = _find_step_state(
                    (run.get("stepStates") or [])[parent_index].get(
                        "children") or [],
                    child_id,
                )
                if not child_state:
                    return "failed"
                if child_state.get("status") == "succeeded":
                    return "succeeded"
                if child_state.get("status") == "skipped":
                    return "skipped"
                now = _iso_from_timestamp(self.clock())
                attempts = int(child_state.get("attempts") or 0) + 1
                child_state["status"] = "running"
                child_state["attempts"] = attempts
                child_state["startedAt"] = (
                    child_state.get("startedAt") or now)
                child_state["endedAt"] = ""
                child_state["error"] = ""
                child_state["outputTruncated"] = False
                run["lastCheckpointAt"] = now
                run["updatedAt"] = now
                self._save()
                run_copy = {
                    "id": run.get("id", ""),
                    "workflowId": run.get("workflowId", ""),
                    "workflowName": run.get("workflowName", ""),
                    "payload": copy.deepcopy(run.get("payload") or {}),
                    "workspace": run.get("workspace", ""),
                    "timeoutSeconds": run.get(
                        "timeoutSeconds", DEFAULT_RUN_TIMEOUT),
                    "startedAt": run.get("startedAt", ""),
                    "createdAt": run.get("createdAt", ""),
                    "stepStates": copy.deepcopy(
                        run.get("stepStates") or []),
                    "trigger": copy.deepcopy(run.get("trigger") or {}),
                }
                child_variables = _template_variables(run_copy)
            result = self._execute_step(
                run_copy,
                child_step,
                child_variables or variables,
                attempts,
                deadline_ts=deadline_ts,
                cancel_event=cancel_event,
                process_key=process_key,
                deadline_kind="group_timeout",
            )
            with self.lock:
                run = self._find_run_locked(run_id)
                if not run or parent_index >= len(
                        run.get("stepStates") or []):
                    return "failed"
                parent_state = (run.get("stepStates") or [])[parent_index]
                child_state = _find_step_state(
                    parent_state.get("children") or [], child_id)
                if not child_state:
                    return "failed"
                now = _iso_from_timestamp(self.clock())
                if self._shutting_down.is_set():
                    return "interrupted"
                if (run.get("status") in TERMINAL_RUN_STATUSES or
                        run.get("cancelRequested")):
                    if child_state.get("status") != "succeeded":
                        child_state["status"] = "cancelled"
                        child_state["endedAt"] = now
                        child_state["error"] = "cancelled"
                        self._save()
                    return "cancelled"
                child_state["endedAt"] = now
                child_state["exitCode"] = result.get("exitCode")
                child_state["outputTruncated"] = bool(
                    result.get("outputTruncated"))
                if result.get("ok"):
                    child_state["status"] = "succeeded"
                    child_state["output"] = result.get("output", "")
                    child_state["error"] = ""
                    run["lastCheckpointAt"] = now
                    run["updatedAt"] = now
                    self._save()
                    return "succeeded"
                kind = result.get("kind") or "failed"
                error = redact_text(
                    result.get("error") or kind, 500,
                    self._extra_secrets_for_run(run))
                if result.get("output"):
                    child_state["output"] = result.get("output", "")
                child_state["error"] = error
                if kind == "cancelled":
                    child_state["status"] = "cancelled"
                    self._save()
                    return "cancelled"
                if kind in ("run_timeout", "group_timeout"):
                    child_state["status"] = "failed"
                    self._save()
                    return "timeout"
                if attempts <= max_retries:
                    child_state["status"] = "retrying"
                    self._save()
                    continue
                child_state["status"] = "failed"
                run["lastCheckpointAt"] = now
                run["updatedAt"] = now
                self._save()
                return "failed"

    def _execute_parallel_step(
        self,
        run_id,
        parent_index,
        step,
        run_copy,
        variables,
        parent_attempts,
    ):
        children = [
            child for child in step.get("steps") or []
            if isinstance(child, dict)
        ]
        with self.lock:
            run = self._find_run_locked(run_id)
            if not run or parent_index >= len(run.get("stepStates") or []):
                return {
                    "ok": False,
                    "kind": "cancelled",
                    "exitCode": None,
                    "error": "parallel_run_unavailable",
                }
            parent_state = run["stepStates"][parent_index]
            for child in children:
                child_state = _find_step_state(
                    parent_state.get("children") or [], child.get("id"))
                if not child_state:
                    continue
                if child_state.get("status") in (
                        "failed", "cancelled", "retrying", "running"):
                    child_state["status"] = "pending"
                    child_state["endedAt"] = ""
                    child_state["error"] = ""
                if not _evaluate_when(child, run):
                    child_state["status"] = "skipped"
                    child_state["skipReason"] = "when_false"
                    child_state["startedAt"] = (
                        child_state.get("startedAt") or
                        _iso_from_timestamp(self.clock()))
                    child_state["endedAt"] = _iso_from_timestamp(
                        self.clock())
                    child_state["error"] = ""
            self._save()
            runnable = []
            for child in children:
                child_state = _find_step_state(
                    parent_state.get("children") or [], child.get("id"))
                if child_state and child_state.get("status") not in (
                        "succeeded", "skipped"):
                    runnable.append(child)

        if not runnable:
            with self.lock:
                run = self._find_run_locked(run_id)
                if not run:
                    return {
                        "ok": False,
                        "kind": "cancelled",
                        "exitCode": None,
                        "error": "parallel_run_unavailable",
                    }
                parent_state = run["stepStates"][parent_index]
                summary = _parallel_result(parent_state)
                failed = summary.get("failed", 0) + summary.get(
                    "cancelled", 0)
                summary["status"] = "failed" if failed else "succeeded"
                parent_state["result"] = summary
                return {
                    "ok": failed == 0,
                    "kind": "parallel_failed" if failed else "ok",
                    "exitCode": None,
                    "error": (
                        "parallel_partial_failure" if failed else ""),
                    "result": summary,
                    "output": _canonical_json(summary),
                }

        group_timeout = float(
            step.get("timeoutSeconds") or DEFAULT_STEP_TIMEOUT)
        clock_now = float(self.clock())
        deadline_ts = clock_now + group_timeout
        start_ts = _parse_timestamp(
            run_copy.get("startedAt") or run_copy.get("createdAt"))
        run_timeout = float(
            run_copy.get("timeoutSeconds") or DEFAULT_RUN_TIMEOUT)
        if start_ts is not None:
            deadline_ts = min(deadline_ts, start_ts + run_timeout)
        concurrency = max(
            1,
            min(
                MAX_PARALLEL_CONCURRENCY,
                int(step.get("maxConcurrency") or 1),
            ),
        )
        cancel_event = threading.Event()
        outcomes = []
        with ThreadPoolExecutor(
                max_workers=min(concurrency, len(runnable)),
                thread_name_prefix="ao-workflow-parallel") as executor:
            future_map = {
                executor.submit(
                    self._execute_parallel_child,
                    run_id,
                    parent_index,
                    step,
                    copy.deepcopy(child),
                    copy.deepcopy(variables),
                    cancel_event,
                    deadline_ts,
                ): child.get("id", "")
                for child in runnable
            }
            for future in as_completed(future_map):
                try:
                    outcome = future.result()
                except Exception:
                    outcome = "failed"
                outcomes.append(outcome)
                if (
                    outcome in ("failed", "timeout") and
                    step.get("failureMode", "failFast") == "failFast"
                ):
                    cancel_event.set()

        with self.lock:
            run = self._find_run_locked(run_id)
            if not run or parent_index >= len(run.get("stepStates") or []):
                return {
                    "ok": False,
                    "kind": "cancelled",
                    "exitCode": None,
                    "error": "parallel_run_unavailable",
                }
            if self._shutting_down.is_set():
                return {
                    "ok": False,
                    "kind": "interrupted",
                    "exitCode": None,
                    "error": "interrupted",
                }
            parent_state = run["stepStates"][parent_index]
            summary = _parallel_result(parent_state)
            failed_count = int(summary.get("failed") or 0)
            cancelled_count = int(summary.get("cancelled") or 0)
            settled_count = sum(
                int(summary.get(key) or 0)
                for key in ("succeeded", "failed", "skipped", "cancelled")
            )
            unfinished_count = max(
                0, int(summary.get("total") or 0) - settled_count)
            if failed_count or cancelled_count or unfinished_count:
                failed_count += unfinished_count
                summary["status"] = "failed"
                summary["failed"] = failed_count
                parent_state["result"] = summary
                first_error = ""
                for wanted_status in ("failed", "cancelled"):
                    for child_state in parent_state.get("children") or []:
                        if child_state.get("status") != wanted_status:
                            continue
                        first_error = str(child_state.get("error") or "")
                        if first_error:
                            break
                    if first_error:
                        break
                if step.get("failureMode", "failFast") == "collect":
                    error = (
                        "parallel_partial_failure: %d/%d succeeded, "
                        "%d failed, %d cancelled" % (
                            int(summary.get("succeeded") or 0),
                            int(summary.get("total") or 0),
                            failed_count,
                            cancelled_count,
                        )
                    )
                else:
                    error = (
                        "parallel_fail_fast: %s" %
                        (first_error or "child step failed")
                    )
                output = _canonical_json(summary)
                max_output = max(
                    MIN_MAX_OUTPUT_BYTES,
                    min(
                        MAX_MAX_OUTPUT_BYTES,
                        int(
                            step.get("maxOutputBytes") or
                            DEFAULT_MAX_OUTPUT_BYTES
                        ),
                    ),
                )
                safe_output, truncated = _decode_limited(
                    output.encode("utf-8"), max_output)
                return {
                    "ok": False,
                    "kind": (
                        "parallel_timeout"
                        if any(outcome == "timeout" for outcome in outcomes)
                        else "parallel_failed"
                    ),
                    "exitCode": None,
                    "error": redact_text(
                        error, 500, self._extra_secrets_for_run(run)),
                    "output": safe_output,
                    "outputTruncated": truncated,
                    "result": summary,
                }
            summary["status"] = "succeeded"
            parent_state["result"] = summary
            output = _canonical_json(summary)
            max_output = max(
                MIN_MAX_OUTPUT_BYTES,
                min(
                    MAX_MAX_OUTPUT_BYTES,
                    int(
                        step.get("maxOutputBytes") or
                        DEFAULT_MAX_OUTPUT_BYTES
                    ),
                ),
            )
            safe_output, truncated = _decode_limited(
                output.encode("utf-8"), max_output)
            return {
                "ok": True,
                "exitCode": 0,
                "output": safe_output,
                "outputTruncated": truncated,
                "result": summary,
            }

    def _prepare_ask_locked(self, run, step, state, now):
        ask = self._find_ask_locked(run.get("id"), step.get("id"))
        if ask and ask.get("status") == "resolved":
            state["status"] = "succeeded"
            state["output"] = ask.get("answer", "")
            state["error"] = ""
            state["startedAt"] = state.get("startedAt") or ask.get("createdAt", now)
            state["endedAt"] = now
            run["updatedAt"] = now
            run["lastCheckpointAt"] = now
            self._save()
            return "continue"
        if ask and ask.get("status") in ("cancelled", "expired"):
            state["status"] = "failed"
            state["error"] = "ask_" + str(ask.get("status"))
            state["endedAt"] = now
            run["status"] = "failed"
            run["error"] = state["error"]
            run["finishedAt"] = now
            run["updatedAt"] = now
            self._save()
            return "stop"
        if not ask:
            variables = _template_variables(run)
            question = redact_text(
                _render_template(step.get("question", ""), variables),
                None,
                self._extra_secrets_for_run(run),
            )
            options = [
                redact_text(
                    _render_template(option, variables),
                    None,
                    self._extra_secrets_for_run(run),
                )
                for option in step.get("options") or []
            ]
            ask = {
                "id": "wa-" + secrets.token_hex(6),
                "runId": run.get("id", ""),
                "workflowId": run.get("workflowId", ""),
                "workflowName": run.get("workflowName", ""),
                "stepId": step.get("id", ""),
                "question": question,
                "options": options,
                "requiredReason": bool(step.get("requiredReason")),
                "status": "pending",
                "answer": "",
                "reason": "",
                "createdAt": now,
                "resolvedAt": "",
                "expiredAt": "",
            }
            self.data.setdefault("asks", []).append(ask)
            if len(self.data["asks"]) > MAX_ASKS:
                resolved = [
                    row for row in self.data["asks"]
                    if row.get("status") != "pending"
                ]
                excess = len(self.data["asks"]) - MAX_ASKS
                drop_ids = {row.get("id") for row in resolved[:excess]}
                if drop_ids:
                    self.data["asks"] = [
                        row for row in self.data["asks"]
                        if row.get("id") not in drop_ids
                    ]
        state["status"] = "waiting_ask"
        state["startedAt"] = state.get("startedAt") or now
        run["status"] = "waiting_ask"
        run["updatedAt"] = now
        run["lastCheckpointAt"] = now
        self._save()
        return "wait"

    def _extra_secrets_for_run(self, run):
        return self._run_secret_values(run) + _environment_secret_values()

    def _resolve_agent_command(self, step):
        configured = str(step.get("command") or "").strip()
        if configured:
            return configured, ""
        if local_agents is None:
            return "", "agent_unavailable: local_agents is not available"
        provider = str(step.get("providerId") or "codex")
        try:
            kind = local_agents.provider_agent_id(provider) or provider
            if callable(self.agent_probe):
                probe = self.agent_probe(kind)
            else:
                probe = local_agents.probe_agent(kind, force=False)
        except Exception as exc:
            return "", "agent_unavailable: " + redact_text(str(exc), 200)
        if not isinstance(probe, dict) or not probe.get("available"):
            reason = (
                (probe or {}).get("reason")
                if isinstance(probe, dict) else "probe failed"
            )
            return "", "agent_unavailable: " + redact_text(
                str(reason or "agent is not installed"), 240)
        command = str(probe.get("command") or "").strip()
        if not command:
            return "", "agent_unavailable: command template is empty"
        return command, ""

    def _resolve_cwd(self, run, step):
        workspace = str(run.get("workspace") or "")
        if workspace:
            root = Path(workspace).expanduser().resolve()
            if not root.is_dir():
                raise WorkflowError(
                    "workspace directory is unavailable",
                    "workspace_unavailable",
                    400,
                )
        else:
            root = self.state_dir / "workflow-tmp" / str(run.get("id") or "")
            root.mkdir(parents=True, exist_ok=True, mode=0o700)
            try:
                os.chmod(root, 0o700)
            except OSError:
                pass
        cwd = _safe_relpath(root, str(step.get("cwd") or ""))
        if not cwd.is_dir():
            raise WorkflowError(
                "step working directory is unavailable", "cwd_unavailable", 400)
        return cwd

    def _process_environment(self, run, step, prompt=""):
        if step.get("type") == "agent":
            env = dict(os.environ)
        else:
            env = {}
            for key in SAFE_CODE_ENV_KEYS:
                value = os.environ.get(key)
                if value:
                    env[key] = value
            env.setdefault("PATH", os.defpath)
        try:
            payload_json = _canonical_json(run.get("payload") or {})
        except (TypeError, ValueError):
            payload_json = "{}"
        env.update({
            "AO_WORKFLOW_PAYLOAD": payload_json,
            "AO_WORKFLOW_RUN_ID": str(run.get("id") or ""),
            "AO_WORKFLOW_WORKFLOW_ID": str(run.get("workflowId") or ""),
            "AO_WORKFLOW_STEP_ID": str(step.get("id") or ""),
            "AO_WORKFLOW_TRIGGER": str(
                (run.get("trigger") or {}).get("type") or "manual"),
        })
        if step.get("type") == "agent":
            env["AGENT_OFFICE_PROMPT"] = prompt
        return env

    def _execute_step(
        self,
        run,
        step,
        variables,
        attempts,
        deadline_ts=None,
        cancel_event=None,
        process_key="",
        deadline_kind="group_timeout",
    ):
        step_type = step.get("type")
        prompt = ""
        try:
            if step_type == "agent":
                command, error = self._resolve_agent_command(step)
                if error:
                    return {
                        "ok": False,
                        "kind": "agent_unavailable",
                        "exitCode": None,
                        "error": error,
                    }
                prompt = _render_template(step.get("prompt", ""), variables)
                if os.name == "nt":
                    argv = ["cmd.exe", "/c", command]
                else:
                    argv = ["/bin/sh", "-c", command]
            elif step_type == "code":
                argv = [
                    _render_template(arg, variables)
                    for arg in step.get("argv") or []
                ]
                if not argv or any("\x00" in arg for arg in argv):
                    return {
                        "ok": False,
                        "kind": "bad_argv",
                        "exitCode": None,
                        "error": "bad_argv: command could not be rendered",
                    }
            else:
                return {
                    "ok": False,
                    "kind": "bad_step_type",
                    "exitCode": None,
                    "error": "unsupported step type",
                }
            cwd = self._resolve_cwd(run, step)
        except WorkflowError as exc:
            return {
                "ok": False,
                "kind": exc.code,
                "exitCode": None,
                "error": "%s: %s" % (exc.code, str(exc)),
            }

        def run_deadline():
            start = _parse_timestamp(run.get("startedAt") or run.get("createdAt"))
            timeout = float(run.get("timeoutSeconds") or DEFAULT_RUN_TIMEOUT)
            return (start + timeout) if start is not None else self.clock() + timeout

        start_now = float(self.clock())
        remaining = run_deadline() - start_now
        if remaining <= 0:
            return {
                "ok": False,
                "kind": "run_timeout",
                "exitCode": None,
                "error": "run_timeout: workflow deadline exceeded",
            }
        step_timeout = float(step.get("timeoutSeconds") or DEFAULT_STEP_TIMEOUT)
        effective_timeout = max(MIN_TIMEOUT, min(step_timeout, remaining))
        timeout_kind = "step_timeout"
        if remaining < step_timeout:
            timeout_kind = "run_timeout"
        if deadline_ts is not None:
            group_remaining = float(deadline_ts) - start_now
            if group_remaining <= 0:
                return {
                    "ok": False,
                    "kind": deadline_kind,
                    "exitCode": None,
                    "error": "%s: workflow group deadline exceeded" %
                    deadline_kind,
                }
            if group_remaining < min(step_timeout, remaining):
                effective_timeout = max(MIN_TIMEOUT, group_remaining)
                timeout_kind = deadline_kind
        if effective_timeout <= MIN_TIMEOUT and timeout_kind == "run_timeout":
            return {
                "ok": False,
                "kind": "run_timeout",
                "exitCode": None,
                "error": "run_timeout: workflow deadline exceeded",
            }
        env = self._process_environment(run, step, prompt)
        secrets_list = self._extra_secrets_for_run(run)
        max_output = max(
            MIN_MAX_OUTPUT_BYTES,
            min(MAX_MAX_OUTPUT_BYTES, int(
                step.get("maxOutputBytes") or DEFAULT_MAX_OUTPUT_BYTES)),
        )
        run_id = str(run.get("id") or "")
        active_process_key = process_key or run_id
        with tempfile.TemporaryFile() as out_file, \
                tempfile.TemporaryFile() as err_file:
            popen_kwargs = {
                "stdin": subprocess.DEVNULL,
                "cwd": str(cwd),
                "env": env,
                "stdout": out_file,
                "stderr": err_file,
                "close_fds": True,
            }
            if os.name != "nt":
                popen_kwargs["start_new_session"] = True
            try:
                proc = subprocess.Popen(argv, **popen_kwargs)
            except OSError as exc:
                return {
                    "ok": False,
                    "kind": "spawn_failed",
                    "exitCode": None,
                    "error": "spawn_failed: " + redact_text(
                        str(exc), 300, secrets_list),
                }
            with self.lock:
                self._processes[active_process_key] = proc
                halted = (
                    self._shutting_down.is_set() or
                    (cancel_event is not None and cancel_event.is_set()) or
                    self._find_run_locked(run_id) is None or
                    self._find_run_locked(run_id).get("status") != "running"
                )
            timed_out = False
            cancelled_wait = False
            try:
                if halted:
                    _terminate_process(proc)
                    return {
                        "ok": False,
                        "kind": "cancelled",
                        "exitCode": None,
                        "error": "cancelled",
                    }
                deadline = time.monotonic() + effective_timeout
                returncode = None
                while True:
                    if (self._shutting_down.is_set() or
                            (cancel_event is not None and
                             cancel_event.is_set())):
                        cancelled_wait = True
                        _terminate_process(proc)
                        returncode = proc.poll()
                        break
                    remaining_wall = deadline - time.monotonic()
                    if remaining_wall <= 0:
                        timed_out = True
                        _terminate_process(proc)
                        returncode = proc.poll()
                        break
                    try:
                        returncode = proc.wait(
                            timeout=min(0.05, remaining_wall))
                        break
                    except subprocess.TimeoutExpired:
                        continue
            finally:
                with self.lock:
                    if self._processes.get(active_process_key) is proc:
                        self._processes.pop(active_process_key, None)
            if self._shutting_down.is_set():
                return {"ok": False, "kind": "interrupted", "exitCode": None,
                        "error": "interrupted"}
            if cancelled_wait:
                return {
                    "ok": False,
                    "kind": "cancelled",
                    "exitCode": returncode,
                    "error": "cancelled",
                }
            with self.lock:
                current = self._find_run_locked(run_id)
                cancelled = (
                    current is None or
                    current.get("status") in TERMINAL_RUN_STATUSES or
                    current.get("cancelRequested")
                )
            if cancelled:
                return {"ok": False, "kind": "cancelled", "exitCode": returncode,
                        "error": "cancelled"}
            out_file.seek(0)
            err_file.seek(0)
            raw_out = out_file.read(max_output + 1)
            raw_err = err_file.read(16 * 1024)
            stdout, out_truncated = _decode_limited(raw_out, max_output)
            stderr_text = raw_err.decode("utf-8", errors="replace")
            safe_output = redact_text(stdout, None, secrets_list)
            safe_error_text = redact_text(
                stderr_text or stdout, 500, secrets_list)
            if timed_out:
                if timeout_kind == "run_timeout":
                    kind = "run_timeout"
                    error = "run_timeout: workflow deadline exceeded"
                elif timeout_kind == "group_timeout":
                    kind = "group_timeout"
                    error = "group_timeout: parallel group timed out"
                else:
                    kind = "step_timeout"
                    error = "step_timeout: step timed out after %ss" % (
                        int(step_timeout) if step_timeout >= 1 else step_timeout)
                return {
                    "ok": False,
                    "kind": kind,
                    "exitCode": returncode,
                    "output": safe_output,
                    "outputTruncated": out_truncated,
                    "error": error,
                }
            if returncode == 0:
                if not safe_output.strip() and stderr_text.strip():
                    safe_output = redact_text(stderr_text, max_output, secrets_list)
                    out_truncated = len(stderr_text.encode("utf-8")) > max_output
                return {
                    "ok": True,
                    "exitCode": 0,
                    "output": safe_output,
                    "outputTruncated": out_truncated,
                }
            detail = safe_error_text or ("exit code %s" % returncode)
            return {
                "ok": False,
                "kind": "exit_nonzero",
                "exitCode": returncode,
                "output": safe_output,
                "outputTruncated": out_truncated,
                "error": "exit_nonzero (%s): %s" % (returncode, detail),
            }
