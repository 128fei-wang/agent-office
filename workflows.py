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
STEP_TYPES = {"agent", "code", "ask"}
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


def _normalize_steps(raw_steps, workspace):
    if not isinstance(raw_steps, list):
        raise WorkflowError("steps must be an array", "bad_steps", 400)
    if not raw_steps:
        raise WorkflowError(
            "steps must contain at least one step", "bad_steps", 400)
    if len(raw_steps) > MAX_STEPS:
        raise WorkflowError(
            "steps exceeds %d items" % MAX_STEPS, "bad_steps", 400)
    out = []
    used_ids = set()
    for index, raw in enumerate(raw_steps):
        if not isinstance(raw, dict):
            raise WorkflowError(
                "step %d must be an object" % (index + 1),
                "bad_steps",
                400,
            )
        step_type = str(raw.get("type") or "").strip().lower()
        if step_type not in STEP_TYPES:
            raise WorkflowError(
                "step %d type must be agent, code, or ask" % (index + 1),
                "bad_step_type",
                400,
            )
        raw_id = raw.get("id", raw.get("stepId"))
        if raw_id in (None, ""):
            base_id = "step-%d" % (index + 1)
            step_id = base_id
            suffix = 2
            while step_id in used_ids:
                step_id = "%s-%d" % (base_id, suffix)
                suffix += 1
        else:
            if not isinstance(raw_id, str) or not STEP_ID_RE.fullmatch(raw_id):
                raise WorkflowError(
                    "step %d id is invalid" % (index + 1),
                    "bad_step_id",
                    400,
                )
            step_id = raw_id
        if step_id in used_ids:
            raise WorkflowError(
                "duplicate step id: " + step_id, "duplicate_step_id", 400)
        used_ids.add(step_id)

        step = {"id": step_id, "type": step_type}
        if raw.get("name") not in (None, ""):
            step["name"] = _clean_text(raw.get("name"), "name", 120)
        if step_type in ("agent", "code"):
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
        out.append(step)
    return out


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

    return {
        "name": name,
        "description": description,
        "workspace": workspace,
        "maxConcurrency": max_concurrency,
        "timeoutSeconds": timeout_seconds,
        "everySeconds": every_seconds,
        "steps": steps,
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
    row.setdefault("createdAt", "")
    row.setdefault("updatedAt", row.get("createdAt", ""))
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
    row.setdefault("payload", {})
    row.setdefault("cancelRequested", False)
    row.setdefault("currentStepIndex", 0)
    row.setdefault("currentStepId", "")
    row.setdefault("startedAt", "")
    row.setdefault("finishedAt", "")
    row.setdefault("error", "")
    row.setdefault("lastCheckpointAt", row.get("updatedAt", ""))
    row.setdefault("trigger", {"type": "manual", "at": row.get("createdAt", "")})
    if not isinstance(row.get("stepStates"), list):
        row["stepStates"] = []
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
    for item in run.get("stepStates") or []:
        if not isinstance(item, dict):
            continue
        step_id = str(item.get("stepId") or "")
        if not step_id:
            continue
        output = str(item.get("output") or "")
        steps[step_id] = {"output": output, "answer": output}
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
            "createdAt": definition.get("createdAt", ""),
            "updatedAt": definition.get("updatedAt", ""),
        }
        return _redact_public_value(row)

    def public_run(self, run, detail=True):
        run = run if isinstance(run, dict) else {}
        secrets_list = self._run_secret_values(run)
        step_states = []
        for state in run.get("stepStates") or []:
            if not isinstance(state, dict):
                continue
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
            }
            error = redact_text(state.get("error", ""), 500, secrets_list)
            if error:
                row["error"] = error
            if detail:
                row["output"] = redact_text(
                    state.get("output", ""), None, secrets_list)
            step_states.append(row)
        trigger_raw = run.get("trigger") if isinstance(
            run.get("trigger"), dict) else {}
        trigger = {
            "type": trigger_raw.get("type", "manual"),
            "at": trigger_raw.get("at", ""),
        }
        if trigger_raw.get("scheduledFor"):
            trigger["scheduledFor"] = trigger_raw.get("scheduledFor")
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
            "error": redact_text(run.get("error", ""), 500, secrets_list),
            "createdAt": run.get("createdAt", ""),
            "startedAt": run.get("startedAt", ""),
            "updatedAt": run.get("updatedAt", ""),
            "finishedAt": run.get("finishedAt", ""),
            "lastCheckpointAt": run.get("lastCheckpointAt", ""),
            "stepStates": step_states,
        }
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
        step_states = []
        for step in steps:
            step_states.append({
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
            })
        trigger = {"type": trigger_type, "at": now}
        if scheduled_for:
            trigger["scheduledFor"] = scheduled_for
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
        proc = None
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
            proc = self._processes.get(run_id)
            self._save()
        if proc is not None:
            _terminate_process(proc)
        with self.lock:
            return self.public_run(run, detail=True)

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
                for state in run.get("stepStates", []):
                    if state.get("status") != "running":
                        continue
                    step = self._step_definition(run, state.get("stepId"))
                    max_retries = int((step or {}).get("maxRetries") or 0)
                    attempts = int(state.get("attempts") or 0)
                    now = _iso_from_timestamp(self.clock())
                    if attempts >= 1 + max_retries:
                        state["status"] = "failed"
                        state["endedAt"] = now
                        state["error"] = (
                            "step_interrupted: retry budget exhausted after restart")
                        run["status"] = "failed"
                        run["error"] = state["error"]
                        run["finishedAt"] = now
                        run["updatedAt"] = now
                    else:
                        state["status"] = "pending"
                        state["error"] = "interrupted; queued for safe retry"
                        state["recoveryCount"] = int(
                            state.get("recoveryCount") or 0) + 1
                        run["lastCheckpointAt"] = now
                        run["updatedAt"] = now
                        recovered += 1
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
        for state in run.get("stepStates", []):
            if state.get("status") in ("running", "waiting_ask", "retrying"):
                state["status"] = "failed"
                state["endedAt"] = now
                state["error"] = redact_text(reason, 300)
        for ask in self.data.get("asks", []):
            if ask.get("runId") == run.get("id") and ask.get("status") == "pending":
                ask["status"] = "expired"
                ask["expiredAt"] = now
        proc = self._processes.get(run.get("id"))
        if proc is not None:
            _terminate_process(proc)

    # -------------------------------------------------------------- execution

    def _find_index(self, run):
        for index, state in enumerate(run.get("stepStates") or []):
            if state.get("status") != "succeeded":
                return index
        return len(run.get("stepStates") or [])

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
                    index = self._find_index(run)
                    if index >= len(run.get("steps") or []):
                        run["status"] = "succeeded"
                        run["finishedAt"] = now
                        run["lastCheckpointAt"] = now
                        self._save()
                        return
                    step = run["steps"][index]
                    state = run["stepStates"][index]
                    run["currentStepIndex"] = index
                    run["currentStepId"] = step.get("id", "")
                    if state.get("status") == "succeeded":
                        continue
                    if step.get("type") == "ask":
                        next_action = self._prepare_ask_locked(run, step, state, now)
                        if next_action == "continue":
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
                    run["updatedAt"] = now
                    run["lastCheckpointAt"] = now
                    if result.get("ok"):
                        state["status"] = "succeeded"
                        state["output"] = result.get("output", "")
                        state["error"] = ""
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

    def _execute_step(self, run, step, variables, attempts):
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
        env = self._process_environment(run, step, prompt)
        secrets_list = self._extra_secrets_for_run(run)
        max_output = max(
            MIN_MAX_OUTPUT_BYTES,
            min(MAX_MAX_OUTPUT_BYTES, int(
                step.get("maxOutputBytes") or DEFAULT_MAX_OUTPUT_BYTES)),
        )
        run_id = str(run.get("id") or "")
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
                self._processes[run_id] = proc
                halted = (
                    self._shutting_down.is_set() or
                    self._find_run_locked(run_id) is None or
                    self._find_run_locked(run_id).get("status") != "running"
                )
            timed_out = False
            try:
                if halted:
                    _terminate_process(proc)
                    return {"ok": False, "kind": "cancelled", "exitCode": None,
                            "error": "cancelled"}
                try:
                    returncode = proc.wait(timeout=effective_timeout)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    _terminate_process(proc)
                    returncode = proc.poll()
            finally:
                with self.lock:
                    if self._processes.get(run_id) is proc:
                        self._processes.pop(run_id, None)
            if self._shutting_down.is_set():
                return {"ok": False, "kind": "interrupted", "exitCode": None,
                        "error": "interrupted"}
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
                elapsed = float(self.clock()) - start_now
                if self.clock() >= run_deadline() or elapsed >= remaining:
                    kind = "run_timeout"
                    error = "run_timeout: workflow deadline exceeded"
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
