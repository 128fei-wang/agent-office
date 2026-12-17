"""Versioned API contract and request-id replay helpers.

This module is intentionally independent of the HTTP handler. It defines the
public contract metadata, validates the write routes that participate in the
unified idempotency layer, and stores bounded replay responses in a private
JSON file. Python 3.9 standard library only.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import tempfile
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path


CONTRACT_VERSION = 1
SCHEMA_VERSION = 1
REPLAY_MAX_ENTRIES = 200
REPLAY_WAIT_SECONDS = 5.0
REPLAY_STATE_FILENAME = "api-idempotency.json"
REQUEST_ID_MAX_LENGTH = 160

REQUEST_ID_HEADERS = (
    "X-Agent-Office-Request-Id",
    "X-Orchestration-Request-Id",
    "Idempotency-Key",
)
REQUEST_ID_BODY_FIELDS = ("requestId", "idempotencyKey")

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")

ERROR_CODE_TABLE = (
    {
        "code": "bad_request",
        "httpStatus": 400,
        "summary": "Malformed JSON, invalid field types, or invalid path ID.",
    },
    {
        "code": "invalid_request_id",
        "httpStatus": 400,
        "summary": "The request id is empty, too long, or contains control characters.",
    },
    {
        "code": "unauthorized",
        "httpStatus": 401,
        "summary": "A browser session or valid principal credential is required.",
    },
    {
        "code": "forbidden",
        "httpStatus": 403,
        "summary": "The authenticated principal cannot perform this write.",
    },
    {
        "code": "not_found",
        "httpStatus": 404,
        "summary": "The addressed run, task, dispatch, gate, watch, or workflow does not exist.",
    },
    {
        "code": "idempotency_conflict",
        "httpStatus": 409,
        "summary": "The same caller, route, and request id was reused with a different payload.",
    },
    {
        "code": "idempotency_in_progress",
        "httpStatus": 409,
        "summary": "An identical request is still running; retry after it settles.",
    },
    {
        "code": "objective_required",
        "httpStatus": 400,
        "summary": "A run objective string is required.",
    },
    {
        "code": "workspace_required",
        "httpStatus": 400,
        "summary": "A workspaceId string is required when creating a run.",
    },
    {
        "code": "title_required",
        "httpStatus": 400,
        "summary": "A task title string is required.",
    },
    {
        "code": "answer_required",
        "httpStatus": 400,
        "summary": "A non-empty gate resolution is required.",
    },
    {
        "code": "text_required",
        "httpStatus": 400,
        "summary": "A non-empty text or body field is required when sending a message.",
    },
    {
        "code": "bad_dependencies",
        "httpStatus": 400,
        "summary": "Task dependencies must be an array of task ids.",
    },
    {
        "code": "bad_mode",
        "httpStatus": 400,
        "summary": "Message mode must be queue, immediate, or interrupt.",
    },
    {
        "code": "bad_name",
        "httpStatus": 400,
        "summary": "A workflow definition name is required and must be valid text.",
    },
    {
        "code": "bad_run_id",
        "httpStatus": 400,
        "summary": "runId must be a safe identifier.",
    },
    {
        "code": "bad_code_run_id",
        "httpStatus": 400,
        "summary": "codeRunId must be a safe identifier.",
    },
    {
        "code": "bad_id",
        "httpStatus": 400,
        "summary": "A Task Folder or project path id must be a safe identifier.",
    },
    {
        "code": "bad_workflow_id",
        "httpStatus": 400,
        "summary": "A workflow path id must be a safe wf-* identifier.",
    },
    {
        "code": "run_required",
        "httpStatus": 400,
        "summary": "A coordinator run-use request requires runId.",
    },
    {
        "code": "task_required",
        "httpStatus": 400,
        "summary": "A coordinator dispatch, accept, or retry request requires taskId.",
    },
    {
        "code": "gate_required",
        "httpStatus": 400,
        "summary": "A coordinator gate-resolve request requires gateId.",
    },
    {
        "code": "dispatch_required",
        "httpStatus": 400,
        "summary": "A coordinator stop request requires dispatchId.",
    },
    {
        "code": "bad_enabled",
        "httpStatus": 400,
        "summary": "PR watch enabled must be a boolean.",
    },
    {
        "code": "bad_force",
        "httpStatus": 400,
        "summary": "Task Folder release force must be a boolean.",
    },
    {
        "code": "bad_draft",
        "httpStatus": 400,
        "summary": "PR rollup draft must be a boolean.",
    },
    {
        "code": "bad_message",
        "httpStatus": 400,
        "summary": "Task Folder commit message must be valid text.",
    },
)


class ContractError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400, details=None):
        super().__init__(message)
        self.code = str(code or "bad_request")
        self.status = int(status or 400)
        self.details = dict(details or {}) if isinstance(details, dict) else {}


class ReplayConflict(ContractError):
    def __init__(self):
        super().__init__(
            "request id was already used with a different payload",
            "idempotency_conflict",
            409,
            {"reason": "payload_mismatch"},
        )


class ReplayInProgress(ContractError):
    def __init__(self):
        super().__init__(
            "an identical request is still in progress",
            "idempotency_in_progress",
            409,
            {"reason": "request_in_progress"},
        )


def error_payload(message, code="bad_request", details=None, request_id=""):
    """Return the unified error envelope, preserving optional details."""
    out = {
        "error": str(message or "request failed"),
        "code": str(code or "bad_request"),
    }
    if isinstance(details, dict) and details:
        out["details"] = copy.deepcopy(details)
    if request_id:
        out["requestId"] = str(request_id)
    return out


def error_from_exception(exc, request_id="", default_code="bad_request"):
    status = int(getattr(exc, "status", 400) or 400)
    code = str(getattr(exc, "code", "") or default_code)
    details = getattr(exc, "details", None)
    return status, error_payload(
        str(exc) or "request failed",
        code,
        details if isinstance(details, dict) else None,
        request_id,
    )


def contract_document():
    """Return the safe, read-only contract summary exposed by the bridge."""
    return {
        "ok": True,
        "apiVersion": "v1",
        "contractVersion": CONTRACT_VERSION,
        "schemaVersion": SCHEMA_VERSION,
        "compatibility": {
            "responseFields": "additive",
            "unknownFields": "ignore",
            "removedFields": "not allowed within contractVersion 1",
        },
        "errorShape": {
            "required": ["error", "code"],
            "optional": ["details", "requestId"],
        },
        "errorCodes": [dict(row) for row in ERROR_CODE_TABLE],
        "idempotency": {
            "headers": list(REQUEST_ID_HEADERS),
            "bodyFields": list(REQUEST_ID_BODY_FIELDS),
            "primaryHeader": REQUEST_ID_HEADERS[0],
            "scope": "caller+method+route+requestId",
            "cacheOnlyStatus": "2xx",
            "replay": "first successful status and response body",
            "conflictStatus": 409,
            "inProgressStatus": 409,
            "maxEntries": REPLAY_MAX_ENTRIES,
            "persisted": True,
            "stateFile": REPLAY_STATE_FILENAME,
            "credentialsPersisted": False,
        },
        "events": {
            "schemaVersion": SCHEMA_VERSION,
            "contractVersion": CONTRACT_VERSION,
            "fields": ["schemaVersion", "contractVersion"],
            "sseEndpoint": "/orchestration/runs/<id>/stream",
            "transcriptEndpoint": "/orchestration/runs/<id>/transcript",
        },
    }


def state_path(state_dir):
    return Path(state_dir) / REPLAY_STATE_FILENAME


def normalize_request_id(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ContractError(
            "requestId must be a string", "invalid_request_id", 400)
    text = value.strip()
    if not text:
        return ""
    if (len(text) > REQUEST_ID_MAX_LENGTH or
            _CONTROL_RE.search(text) or "\n" in text or "\r" in text):
        raise ContractError(
            "requestId is invalid or exceeds %d characters" %
            REQUEST_ID_MAX_LENGTH,
            "invalid_request_id",
            400,
        )
    return text


def _header_value(headers, name):
    if headers is None:
        return None
    try:
        direct = headers.get(name)
    except Exception:
        direct = None
    if direct not in (None, ""):
        return direct
    try:
        items = list(headers.items())
    except Exception:
        items = []
    wanted = name.lower()
    for key, value in items:
        if str(key or "").lower() == wanted and value not in (None, ""):
            return value
    return None


def extract_request_id(headers, body=None):
    """Extract one validated request id from headers or the JSON body."""
    for name in REQUEST_ID_HEADERS:
        value = _header_value(headers, name)
        if value in (None, ""):
            continue
        request_id = normalize_request_id(value)
        if request_id:
            return request_id
    body = body if isinstance(body, dict) else {}
    for field in REQUEST_ID_BODY_FIELDS:
        if field not in body or body.get(field) in (None, ""):
            continue
        request_id = normalize_request_id(body.get(field))
        if request_id:
            return request_id
    return ""


def body_without_request_ids(body):
    if not isinstance(body, dict):
        return body
    return {
        key: value for key, value in body.items()
        if key not in REQUEST_ID_BODY_FIELDS
    }


def payload_fingerprint(body):
    """Hash the semantic request body while ignoring idempotency metadata."""
    normalized = body_without_request_ids(body if body is not None else {})
    try:
        canonical = json.dumps(
            normalized,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
            default=str,
        )
    except (TypeError, ValueError):
        raise ContractError(
            "request body must be JSON serializable", "bad_request", 400)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def caller_digest(credential, namespace="browser"):
    """Return a non-reversible principal key suitable for persistence."""
    label = str(namespace or "caller")
    value = str(credential or "")
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()
    return label + ":" + digest


def scope_key(caller, method, route, request_id):
    raw = json.dumps(
        [
            str(caller or ""),
            str(method or "").upper(),
            str(route or ""),
            str(request_id or ""),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def replay_conflict(cached, caller="", method="", route="", fingerprint=""):
    """Return True when a stored replay entry belongs to a different request."""
    if not isinstance(cached, dict):
        return True
    # Entries written before contract v1 did not record fingerprints; keep
    # replaying those for compatibility.
    if not cached.get("fingerprint"):
        return False
    checks = (
        ("caller", caller),
        ("method", str(method or "").upper()),
        ("route", route),
        ("fingerprint", fingerprint),
    )
    for key, expected in checks:
        stored = cached.get(key)
        if stored not in (None, "") and expected and stored != expected:
            return True
    return False


def _require_text(body, field, limit, code):
    if field not in body or not isinstance(body.get(field), str):
        raise ContractError(field + " is required", code, 400)
    text = body.get(field).strip()
    if not text:
        raise ContractError(field + " is required", code, 400)
    if _CONTROL_RE.search(text):
        raise ContractError(
            field + " contains control characters", code, 400)
    return text[:limit]


def _safe_identifier(value, code="bad_request", field="id"):
    text = str(value or "").strip()
    if not text or not _SAFE_ID_RE.fullmatch(text):
        raise ContractError(
            field + " must be a safe identifier", code, 400)
    return text


ROUTE_PATTERNS = (
    (
        "POST",
        re.compile(r"^/orchestration/runs$"),
        "orchestration.runs.create",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/runs/([^/]+)/use$"),
        "orchestration.runs.use",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/runs/([^/]+)/(start|pause)$"),
        "orchestration.runs.control",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/runs/([^/]+)/tasks$"),
        "orchestration.tasks.create",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/runs/([^/]+)/(messages|send|queue)$"),
        "orchestration.messages",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/tasks/([^/]+)/(dispatch|accept)$"),
        "orchestration.tasks.action",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/gates/([^/]+)/resolve$"),
        "orchestration.gates.resolve",
    ),
    (
        "POST",
        re.compile(r"^/orchestration/dispatches/([^/]+)/(stop|retry)$"),
        "orchestration.dispatches.action",
    ),
    (
        "POST",
        re.compile(r"^/pr-watches$"),
        "pr_watches.create",
    ),
    (
        "POST",
        re.compile(
            r"^/pr-watches/([^/]+)/(toggle|policy|check|webhook-secret)$"),
        "pr_watches.update",
    ),
    (
        "DELETE",
        re.compile(r"^/pr-watches/([^/]+)(?:/webhook-secret)?$"),
        "pr_watches.delete",
    ),
    (
        "POST",
        re.compile(
            r"^/multi-repo/task-folders/([^/]+)/(commit|release|pr-rollup)$"),
        "multi_repo.task_folder.action",
    ),
    (
        "POST",
        re.compile(r"^/workflows$"),
        "workflows.define",
    ),
    (
        "PATCH",
        re.compile(r"^/workflows/([^/]+)$"),
        "workflows.define",
    ),
    (
        "POST",
        re.compile(r"^/workflows/([^/]+)/start$"),
        "workflows.start",
    ),
)


def _normalized_path(path):
    text = str(path or "/")
    if not text.startswith("/"):
        text = "/" + text
    if text != "/":
        text = text.rstrip("/")
    return text


def classify_route(method, path):
    method_name = str(method or "").upper()
    route_path = _normalized_path(path)
    for expected_method, pattern, name in ROUTE_PATTERNS:
        if method_name != expected_method:
            continue
        match = pattern.fullmatch(route_path)
        if match:
            return name, match
    return "", None


def is_idempotent_route(method, path):
    return bool(classify_route(method, path)[0])


def validate_route_request(method, path, body=None):
    """Validate and lightly normalize a participating write request.

    Domain stores still perform their own deeper validation. This layer only
    enforces the shared contract fields and returns a shallow copy with the
    normalized values, never mutating the caller's mapping.
    """
    if body is None:
        body = {}
    if not isinstance(body, dict):
        raise ContractError("request body must be an object", "bad_request", 400)
    name, match = classify_route(method, path)
    if not name:
        return dict(body)
    out = dict(body)
    if match is not None and match.groups():
        id_code = "bad_request"
        if name in ("workflows.define", "workflows.start"):
            id_code = "bad_workflow_id"
        elif name == "multi_repo.task_folder.action":
            id_code = "bad_id"
        _safe_identifier(match.group(1), id_code)

    if name == "orchestration.runs.create":
        out["objective"] = _require_text(
            out, "objective", 4000, "objective_required")
        out["workspaceId"] = _require_text(
            out, "workspaceId", 120, "workspace_required")
        return out
    if name == "orchestration.tasks.create":
        out["title"] = _require_text(
            out, "title", 300, "title_required")
        if "deps" in out and out.get("deps") is not None:
            deps = out.get("deps")
            if not isinstance(deps, list):
                raise ContractError(
                    "deps must be an array of task ids",
                    "bad_dependencies",
                    400,
                )
            clean = []
            for item in deps:
                if not isinstance(item, str) or not item.strip():
                    raise ContractError(
                        "deps must be an array of task ids",
                        "bad_dependencies",
                        400,
                    )
                clean.append(item.strip())
            out["deps"] = clean
        elif out.get("deps") is None and "deps" in out:
            out["deps"] = []
        return out
    if name == "orchestration.gates.resolve":
        out["resolution"] = _require_text(
            out, "resolution", 4000, "answer_required")
        return out
    if name == "orchestration.messages":
        route_path = _normalized_path(path)
        is_send = (
            route_path.endswith("/send") or
            route_path.endswith("/queue") or
            any(key in out for key in (
                "target", "to", "mode", "deliveryMode", "route", "routes"))
        )
        if is_send:
            raw_text = out.get("text") if "text" in out else out.get("body")
            if not isinstance(raw_text, str) or not raw_text.strip():
                raise ContractError(
                    "text is required", "text_required", 400)
        mode = str(out.get("mode") or out.get("deliveryMode") or "")
        mode = mode.strip().lower()
        if mode and mode not in ("queue", "immediate", "interrupt"):
            raise ContractError(
                "mode must be one of: queue, immediate, interrupt",
                "bad_mode",
                400,
            )
        return out
    if name == "orchestration.tasks.action":
        if "dispatchId" in out and out.get("dispatchId") not in (None, ""):
            if not isinstance(out.get("dispatchId"), str):
                raise ContractError(
                    "dispatchId must be a string", "bad_request", 400)
            out["dispatchId"] = out["dispatchId"].strip()[:80]
        return out
    if name == "pr_watches.create":
        run_id = out.get("runId")
        if (not isinstance(run_id, str) or
                not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,79}", run_id)):
            raise ContractError(
                "runId is required and must be a safe identifier",
                "bad_run_id",
                400,
            )
        out["runId"] = run_id
        if out.get("codeRunId") not in (None, ""):
            code_run_id = out.get("codeRunId")
            if (not isinstance(code_run_id, str) or
                    not re.fullmatch(
                        r"[A-Za-z0-9][A-Za-z0-9._:-]{0,79}", code_run_id)):
                raise ContractError(
                    "codeRunId must be a safe identifier",
                    "bad_code_run_id",
                    400,
                )
            out["codeRunId"] = code_run_id
        if out.get("prUrl") in (None, "") and not out.get("codeRunId"):
            raise ContractError(
                "prUrl or codeRunId is required", "bad_pr_url", 400)
        if "prUrl" in out and out.get("prUrl") not in (None, ""):
            if not isinstance(out.get("prUrl"), str):
                raise ContractError(
                    "prUrl must be an https pull request URL",
                    "bad_pr_url",
                    400,
                )
        return out
    if name == "pr_watches.update":
        action = match.group(2)
        if action == "toggle" and not isinstance(out.get("enabled"), bool):
            raise ContractError(
                "enabled must be a boolean", "bad_enabled", 400)
        return out
    if name == "multi_repo.task_folder.action":
        action = match.group(2)
        if action == "commit" and "message" in out:
            message = out.get("message")
            if (not isinstance(message, str) or
                    _CONTROL_RE.search(message)):
                raise ContractError(
                    "message must be valid text", "bad_message", 400)
        if action == "release" and "force" in out:
            if not isinstance(out.get("force"), bool):
                raise ContractError(
                    "force must be a boolean", "bad_force", 400)
        if action == "pr-rollup" and "draft" in out:
            if not isinstance(out.get("draft"), bool):
                raise ContractError(
                    "draft must be a boolean", "bad_draft", 400)
        return out
    if name == "workflows.define":
        if "name" in out and out.get("name") is not None:
            name_value = out.get("name")
            if not isinstance(name_value, str):
                raise ContractError(
                    "name must be a string", "bad_name", 400)
            cleaned = name_value.strip()
            if (not cleaned or len(cleaned) > 120 or
                    _CONTROL_RE.search(cleaned)):
                raise ContractError(
                    "name is required and must be valid text", "bad_name", 400)
            out["name"] = cleaned
        elif str(method or "").upper() == "POST":
            raise ContractError("name is required", "bad_name", 400)
        return out
    return out


def validate_coordinator_request(action, body=None):
    """Validate coordinator write actions that share the public contract."""
    if body is None:
        body = {}
    if not isinstance(body, dict):
        raise ContractError("request body must be an object", "bad_request", 400)
    out = dict(body)
    action_name = str(action or "")
    if action_name == "task-add":
        return validate_route_request(
            "POST", "/orchestration/runs/run-contract/tasks", out)
    if action_name == "send":
        return validate_route_request(
            "POST", "/orchestration/runs/run-contract/send", out)
    if action_name == "gate-resolve":
        gate_id = (
            out.get("gateId") if out.get("gateId") not in (None, "")
            else out.get("gate")
        )
        if not isinstance(gate_id, str) or not gate_id.strip():
            raise ContractError("gateId is required", "gate_required", 400)
        out["gateId"] = _safe_identifier(
            gate_id.strip(), "bad_request", "gateId")
        if out.get("resolution") in (None, ""):
            out["resolution"] = out.get("answer")
        out["resolution"] = _require_text(
            out, "resolution", 4000, "answer_required")
        return out
    if action_name == "run-use":
        run_id = (
            out.get("runId") or out.get("targetRunId") or out.get("id")
        )
        if not isinstance(run_id, str) or not run_id.strip():
            raise ContractError("runId is required", "run_required", 400)
        out["runId"] = _safe_identifier(
            run_id.strip(), "run_required", "runId")
        return out
    if action_name in ("dispatch", "accept"):
        if not isinstance(out.get("taskId"), str) or not out.get("taskId", "").strip():
            raise ContractError("taskId is required", "task_required", 400)
        out["taskId"] = _safe_identifier(
            out["taskId"], "bad_request", "taskId")
        return out
    if action_name == "stop":
        if not isinstance(out.get("dispatchId"), str) or not out.get("dispatchId", "").strip():
            raise ContractError(
                "dispatchId is required", "dispatch_required", 400)
        out["dispatchId"] = _safe_identifier(
            out["dispatchId"], "bad_request", "dispatchId")
        return out
    if action_name == "retry":
        if not isinstance(out.get("taskId"), str) or not out.get("taskId", "").strip():
            raise ContractError("taskId is required", "task_required", 400)
        out["taskId"] = _safe_identifier(
            out["taskId"], "bad_request", "taskId")
        return out
    return out


class ReplayClaim:
    """One in-flight or cached request-id claim returned by the cache."""

    def __init__(
            self, key="", token="", fingerprint="", request_id="",
            cached=None):
        self.key = key
        self.token = token
        self.fingerprint = fingerprint
        self.request_id = request_id
        self.cached = copy.deepcopy(cached) if isinstance(cached, dict) else None

    @property
    def noop(self):
        return not self.key


class RequestReplayCache:
    """Bounded, thread-safe, atomically persisted request replay cache."""

    def __init__(self, path, max_entries=REPLAY_MAX_ENTRIES):
        self.path = Path(path)
        self.max_entries = max(1, int(max_entries or REPLAY_MAX_ENTRIES))
        self._entries = OrderedDict()
        self._inflight = {}
        self._lock = threading.RLock()
        self._condition = threading.Condition(self._lock)
        self._load()

    def _load(self):
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeDecodeError):
            return
        rows = raw.get("entries") if isinstance(raw, dict) else None
        if not isinstance(rows, list):
            return
        for row in rows:
            if not isinstance(row, dict):
                continue
            key = str(row.get("key") or "")
            status = row.get("status")
            if not key or not isinstance(status, int) or not (
                    200 <= status < 300) or "body" not in row:
                continue
            entry = copy.deepcopy(row)
            self._entries.pop(key, None)
            self._entries[key] = entry
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def _save_locked(self):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        except OSError:
            return
        try:
            payload = json.dumps(
                {
                    "version": 1,
                    "contractVersion": CONTRACT_VERSION,
                    "entries": list(self._entries.values()),
                },
                ensure_ascii=False,
                separators=(",", ":"),
                allow_nan=False,
            )
        except (TypeError, ValueError):
            return
        fd = None
        tmp_name = ""
        try:
            fd, tmp_name = tempfile.mkstemp(
                dir=str(self.path.parent),
                prefix=".api-idempotency-",
                suffix=".json",
            )
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                fd = None
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, self.path)
            os.chmod(self.path, 0o600)
        except (OSError, TypeError, ValueError):
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
            if tmp_name:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass

    def size(self):
        with self._lock:
            return len(self._entries)

    def begin(self, caller, method, route, request_id, body,
              wait_seconds=REPLAY_WAIT_SECONDS):
        request_id = normalize_request_id(request_id)
        if not request_id:
            return ReplayClaim()
        method_name = str(method or "").upper()
        route_text = str(route or "")
        key = scope_key(caller, method_name, route_text, request_id)
        fingerprint = payload_fingerprint(body)
        deadline = time.monotonic() + max(0.0, float(wait_seconds))
        with self._condition:
            while True:
                existing = self._entries.get(key)
                if existing is not None:
                    if existing.get("fingerprint") != fingerprint:
                        raise ReplayConflict()
                    last_key = next(reversed(self._entries), "")
                    self._entries.move_to_end(key)
                    if last_key and last_key != key:
                        self._save_locked()
                    return ReplayClaim(
                        key=key,
                        fingerprint=fingerprint,
                        request_id=request_id,
                        cached={
                            "status": int(existing.get("status") or 200),
                            "body": copy.deepcopy(existing.get("body")),
                        },
                    )
                inflight = self._inflight.get(key)
                if inflight is None:
                    break
                if inflight.get("fingerprint") != fingerprint:
                    raise ReplayConflict()
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ReplayInProgress()
                self._condition.wait(min(remaining, 0.25))
            token = uuid.uuid4().hex
            self._inflight[key] = {
                "token": token,
                "fingerprint": fingerprint,
                "requestId": request_id,
            }
            return ReplayClaim(
                key=key,
                token=token,
                fingerprint=fingerprint,
                request_id=request_id,
            )

    def complete(self, claim, status, body):
        if claim is None or claim.noop:
            return
        status = int(status)
        if not (200 <= status < 300):
            self.abort(claim)
            return
        with self._condition:
            inflight = self._inflight.get(claim.key)
            if inflight and inflight.get("token") != claim.token:
                return
            self._inflight.pop(claim.key, None)
            now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            self._entries.pop(claim.key, None)
            self._entries[claim.key] = {
                "key": claim.key,
                "requestId": claim.request_id,
                "fingerprint": claim.fingerprint,
                "status": status,
                "body": copy.deepcopy(body),
                "updatedAt": now,
            }
            while len(self._entries) > self.max_entries:
                self._entries.popitem(last=False)
            self._save_locked()
            self._condition.notify_all()

    def abort(self, claim):
        if claim is None or claim.noop:
            return
        with self._condition:
            inflight = self._inflight.get(claim.key)
            if inflight and inflight.get("token") == claim.token:
                self._inflight.pop(claim.key, None)
            self._condition.notify_all()
