#!/usr/bin/env python3
"""Multi-machine migration and offline queue package support.

The exporter writes one self-contained JSON package.  Orchestration metadata
is copied through an allowlist and recursively redacted; raw logs, diffs from
workers, credentials and remote runtime tokens are never included.  Git
changes are carried as an optional bundle of commits ahead of the base branch,
ordered staged/unstaged binary patches, and untracked regular files.

Imports are deliberately conservative:

* target state and repository conflicts are checked before any mutation;
* a dirty target repository is refused;
* imported runs are paused, active dispatches become ``superseded`` and the
  coordinator event queue is cleared, so nothing runs or sends automatically;
* repeated imports are idempotent by package/migration id and request id.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import copy
import hashlib
import hmac
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

try:
    import fcntl
except ImportError:  # pragma: no cover - macOS/Linux are the supported hosts
    fcntl = None

import code_workspace
import orchestration
import remote_hosts

SCHEMA = "agent-office.migration"
SCHEMA_VERSION = 1
LEDGER_VERSION = 1
LEDGER_FILE = "migrations.json"
MAX_PACKAGE_BYTES = 64 * 1024 * 1024
MAX_BUNDLE_BYTES = 24 * 1024 * 1024
MAX_PATCH_BYTES = 4 * 1024 * 1024
MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024
MAX_UNTRACKED_TOTAL_BYTES = 8 * 1024 * 1024
MAX_UNTRACKED_FILES = 500
MAX_AHEAD_COMMITS = 100
MAX_LEDGER_RECORDS = 200
MAX_TEXT = 12000

_LOCAL_LOCK = threading.RLock()
_MIGRATION_ID_RE = re.compile(r"^mig-[a-f0-9]{16,64}$")
_SECRET_SCAN_PATTERNS = (
    re.compile(r"(?<![A-Za-z0-9_-])ao_(?:pair|poll|sess)_[A-Za-z0-9_-]{8,}"),
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{12,}"),
    re.compile(
        r"(?i)(?:api[_-]?key|access[_-]?token|secret[_-]?key|password|"
        r"passwd)\s*[=:]\s*[\"']?[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(
        r"(?i)--(?:token|password|passwd|api-key|secret)\s+"
        r"[A-Za-z0-9._~+/=-]{8,}"),
)

_SENSITIVE_KEYS = {
    "authorization", "cookie", "cookies", "credential", "credentials",
    "password", "passwd", "secret", "secrets", "token", "tokens",
    "accesstoken", "sessiontoken", "polltoken", "pairingtoken",
    "tokenhash", "pollhash", "codehash", "apikey", "privatekey",
    "pairingcode", "pairinguri", "qrpayload", "coordinatorrequests",
}
_SENSITIVE_SUFFIXES = (
    "token", "secret", "password", "passwd", "apikey", "privatekey",
    "credential", "credentials", "cookie", "cookies", "tokenhash",
    "pollhash", "codehash",
)
_OMITTED_GENERIC_KEYS = {
    "log", "logs", "rawlog", "rawlogs", "stdout", "stderr", "output",
    "outputtail", "remoteoutputtail", "setupoutput", "readinessoutput",
    "setupLog".lower(), "readinesslog", "diff", "tests", "rawevents",
    "remoteevents", "remotecoderun", "toolcalls", "transcript",
}

RUN_FIELDS = (
    "id", "objective", "workspaceId", "environment", "hostId", "transport",
    "permissionMode", "mode", "coordinatorAgent", "coordinatorCmd",
    "coordinatorProviderId", "coordinatorModel", "coordinatorEffort",
    "coordinatorRuntimeOptions", "agentCmd", "agentName", "executor",
    "providerId", "model", "effort", "baseBranch", "setupCommand",
    "setupMode", "readinessCommand", "readinessTimeout", "testCommand",
    "base", "allowedPaths", "allowedTools", "timeout", "concurrency",
    "maxWorkers", "autoReleaseSeconds", "autoReleaseAt", "status", "source",
    "createdAt", "updatedAt", "goal", "handoffTokenBudget",
)
TASK_FIELDS = (
    "id", "runId", "title", "spec", "deps", "status", "result", "note",
    "dispatchIds", "winnerDispatchId", "parentTaskId", "parentDispatchId",
    "depth", "gateOpen", "order", "createdAt", "updatedAt", "source",
    "removed", "removedAt", "removedBy", "model", "effort", "providerId",
    "baseBranch", "setupCommand", "setupMode", "readinessCommand",
    "readinessTimeout", "autoReleaseSeconds", "autoReleaseAt", "hostId",
    "environment", "transport", "handoffTokenBudget",
)
DISPATCH_FIELDS = (
    "id", "runId", "taskId", "parentDispatchId", "depth", "environment",
    "hostId", "transport", "permissionMode", "status", "agentName",
    "providerId", "model", "effort", "source", "startedAt", "endedAt",
    "summary", "error", "outcome", "branch", "baseBranch", "base",
    "testCommand", "setupMode", "setupStatus", "setupExecuted",
    "setupReused", "setupExitCode", "setupError", "readinessCommand",
    "readinessTimeout", "readinessStatus", "readinessReady",
    "readinessProbed", "readinessExitCode", "readinessError", "failedStage",
    "errorDetails", "diffStat", "keepOpen", "autoReleaseAt",
    "autoReleaseSeconds", "releaseState", "releaseRetainReason", "released",
    "releasedAt", "releasedBy", "releaseMode", "releaseReason",
    "worktreeState", "worktreeRetainReason", "abandoned", "abandonReason",
    "fenced", "stopReason", "stopProof", "remoteHostId", "remoteStatus",
)
MESSAGE_FIELDS = (
    "id", "runId", "taskId", "dispatchId", "type", "subject", "body",
    "createdAt", "read", "readAt", "readBy", "source", "from", "priority",
    "threadId", "parentMessageId", "messageId", "target", "targetType",
)
QUEUE_FIELDS = (
    "id", "runId", "target", "targetType", "targetLabel", "text", "mode",
    "status", "priority", "threadId", "parentMessageId", "read", "readAt",
    "readBy", "broadcastId", "routeKind", "routeSelector", "order",
    "createdAt", "updatedAt", "editedAt", "createdBy", "source", "from",
    "providerId", "model", "effort", "permissionMode", "handoffTokenBudget",
    "requestId", "deliveredAt", "deliveryStartedAt", "deliveryAction",
    "deliveredToDispatchId", "deliveryDispatchId", "deliveryTaskId",
    "deliveryBoundary", "deferredReason", "blockedReason", "error",
    "originalText", "keepOpen", "goalContinuation", "goalIteration",
    "goalRevision", "sentNowAt", "previousMode",
)
GATE_FIELDS = (
    "id", "runId", "taskId", "dispatchId", "kind", "agentName",
    "parentDispatchId", "depth", "question", "options", "resolution",
    "status", "createdAt", "resolvedAt", "resolvedBy",
)
COMMAND_FIELDS = {
    "agentCmd", "coordinatorCmd", "setupCommand", "readinessCommand",
    "testCommand",
}


class MigrationError(RuntimeError):
    def __init__(self, message, code="migration_error", status=409,
                 details=None):
        safe_message = remote_hosts.redact_text(message)
        super().__init__(safe_message)
        self.code = str(code or "migration_error")
        self.status = int(status or 400)
        self.details = remote_hosts.redact_secrets(
            dict(details or {}) if isinstance(details, dict) else {})

    def public(self):
        return {
            "error": str(self),
            "code": self.code,
            "status": self.status,
            "details": dict(self.details),
        }


def _text(value, limit=MAX_TEXT):
    return str(value or "").strip()[:limit]


def _now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha256_bytes(value):
    return hashlib.sha256(value).hexdigest()


def _sha256_json(value):
    return _sha256_bytes(_canonical_json(value).encode("utf-8"))


def _atomic_write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    payload = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=".migration-", suffix=".json")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _read_json_file(path, code="migration_package_invalid", status=400):
    path = Path(path)
    try:
        if path.stat().st_size > MAX_PACKAGE_BYTES:
            raise MigrationError(
                "migration package is too large",
                "migration_package_too_large", 413)
        raw = path.read_text("utf-8")
        value = json.loads(raw)
    except MigrationError:
        raise
    except (OSError, ValueError) as exc:
        raise MigrationError(
            "migration JSON could not be read: " + str(exc)[:200],
            code, status)
    if not isinstance(value, dict):
        raise MigrationError(
            "migration JSON must be an object", code, status)
    return value


def _state_dir(path):
    value = _text(path, 1000)
    if not value:
        raise MigrationError(
            "an explicit state directory is required",
            "migration_state_required", 400)
    return Path(value).expanduser().resolve()


@contextlib.contextmanager
def _migration_lock(state_dir):
    state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = state_dir / "migrations.lock"
    with _LOCAL_LOCK:
        fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
        try:
            try:
                os.fchmod(fd, 0o600)
            except OSError:
                pass
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            if fcntl is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
            os.close(fd)


def _ledger_path(state_dir):
    return state_dir / LEDGER_FILE


def _load_ledger(state_dir):
    path = _ledger_path(state_dir)
    if not path.exists():
        return {"version": LEDGER_VERSION, "records": []}
    try:
        raw = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as exc:
        raise MigrationError(
            "migration ledger is unreadable: " + str(exc)[:160],
            "migration_ledger_invalid", 409)
    if not isinstance(raw, dict):
        raise MigrationError("migration ledger is invalid",
                             "migration_ledger_invalid", 409)
    records = raw.get("records")
    if not isinstance(records, list):
        raw["records"] = []
    raw["version"] = LEDGER_VERSION
    return raw


def _find_ledger_record(ledger, migration_id, request_id, package_sha):
    records = ledger.get("records") or []
    by_migration = next((
        row for row in records
        if str(row.get("migrationId") or "") == migration_id), None)
    by_request = next((
        row for row in records
        if request_id and str(row.get("requestId") or "") == request_id), None)
    if by_request and (
            by_request.get("migrationId") != migration_id or
            by_request.get("packageSha256") != package_sha):
        raise MigrationError(
            "request id was already used for a different migration",
            "migration_request_conflict", 409)
    if by_migration and by_migration.get("packageSha256") != package_sha:
        raise MigrationError(
            "migration id was already used for a different package",
            "migration_id_conflict", 409)
    return by_migration or by_request


def _record_ledger(state_dir, ledger, record):
    records = list(ledger.get("records") or [])
    records = [
        row for row in records
        if row.get("migrationId") != record.get("migrationId")]
    records.append(record)
    if len(records) > MAX_LEDGER_RECORDS:
        records = records[-MAX_LEDGER_RECORDS:]
    ledger = {"version": LEDGER_VERSION, "records": records}
    _atomic_write_json(_ledger_path(state_dir), ledger)
    return ledger


def _normalized_key(key):
    return re.sub(r"[^a-z0-9]", "", str(key or "").lower())


def _sensitive_key(key):
    normalized = _normalized_key(key)
    if normalized in _SENSITIVE_KEYS:
        return True
    return any(normalized.endswith(suffix) for suffix in _SENSITIVE_SUFFIXES)


def _omitted_generic_key(key):
    normalized = _normalized_key(key)
    return normalized in _OMITTED_GENERIC_KEYS


def _high_confidence_secret(text):
    value = str(text or "")
    for pattern in _SECRET_SCAN_PATTERNS:
        if pattern.search(value):
            return True
    return False


def _sanitize_generic(value, redacted_fields=None, path=""):
    redacted_fields = redacted_fields if redacted_fields is not None else set()
    if isinstance(value, str):
        clean = remote_hosts.redact_text(value)
        if clean != value and path:
            redacted_fields.add(path)
        return clean[:MAX_TEXT]
    if isinstance(value, (int, float, bool)) or value is None:
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value
    if isinstance(value, list):
        return [
            _sanitize_generic(item, redacted_fields,
                              "%s[]" % path if path else "[]")
            for item in value
        ]
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if _sensitive_key(key) or _omitted_generic_key(key):
                if path:
                    redacted_fields.add(path + "." + str(key))
                continue
            child_path = (path + "." + str(key)) if path else str(key)
            out[remote_hosts.redact_text(key)] = _sanitize_generic(
                item, redacted_fields, child_path)
        return out
    return _text(value, MAX_TEXT)


def _sanitize_row(row, fields, redacted_fields, path):
    row = row if isinstance(row, dict) else {}
    out = {}
    commands = {}
    for key in fields:
        if key not in row:
            continue
        value = row.get(key)
        child_path = "%s.%s" % (path, key)
        if key in COMMAND_FIELDS and isinstance(value, str):
            clean = remote_hosts.redact_text(value)
            if clean != value:
                redacted_fields.add(child_path)
                commands[key + "Redacted"] = True
                out[key] = ""
            else:
                out[key] = value[:4000]
            continue
        if key in ("errorDetails", "goal", "coordinatorRuntimeOptions"):
            out[key] = _sanitize_generic(value, redacted_fields, child_path)
            continue
        if isinstance(value, str):
            clean = remote_hosts.redact_text(value)
            if clean != value:
                redacted_fields.add(child_path)
            if key in ("objective", "spec", "body", "text", "question",
                       "result", "summary", "error", "note"):
                out[key] = clean[:MAX_TEXT]
            else:
                out[key] = clean[:2000]
        elif isinstance(value, list):
            out[key] = [
                _sanitize_generic(item, redacted_fields,
                                  child_path + "[]")
                for item in value[:500]
            ]
        elif isinstance(value, dict):
            out[key] = _sanitize_generic(
                value, redacted_fields, child_path)
        elif isinstance(value, float) and not math.isfinite(value):
            out[key] = None
        elif isinstance(value, (int, bool)) or value is None or isinstance(
                value, float):
            out[key] = value
        else:
            out[key] = remote_hosts.redact_text(value)[:2000]
    out.update(commands)
    return out


def _git_env(extra=None):
    env = dict(os.environ)
    env.update({
        "GIT_TERMINAL_PROMPT": "0",
        "LC_ALL": "C",
    })
    if extra:
        env.update(extra)
    return env


def _git(repo, *args, check=True, env=None, input_bytes=None,
         timeout=120):
    command = [
        "git", "-c", "core.hooksPath=/dev/null", "-C", str(repo),
        *[str(item) for item in args],
    ]
    try:
        result = subprocess.run(
            command, input=input_bytes, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, env=_git_env(env), timeout=timeout,
            check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise MigrationError(
            "git command failed: " + str(exc)[:200],
            "migration_git_failed", 409)
    if check and result.returncode != 0:
        detail = remote_hosts.redact_text(
            result.stderr.decode("utf-8", "replace")[:400])
        raise MigrationError(
            "git command failed: " + (detail or "unknown error"),
            "migration_git_failed", 409,
            details={"gitCommand": str(args[0] if args else "")})
    return result


def _repo_root(path):
    if not path:
        raise MigrationError("repository path is required",
                             "migration_repo_required", 400)
    candidate = Path(str(path)).expanduser()
    if not candidate.exists() or not candidate.is_dir():
        raise MigrationError(
            "repository path does not exist: " + str(candidate)[:300],
            "migration_repo_not_found", 404)
    result = _git(candidate, "rev-parse", "--show-toplevel", check=False)
    if result.returncode != 0:
        raise MigrationError(
            "path is not a git repository",
            "migration_repo_invalid", 400)
    return Path(result.stdout.decode("utf-8", "replace").strip()).resolve()


def _status_output(repo):
    return _git(
        repo, "status", "--porcelain=v1", "-z",
        "--untracked-files=all").stdout


def _rev_parse(repo, value):
    text = _text(value, 300)
    if not text or text.startswith("-"):
        return ""
    result = _git(
        repo, "rev-parse", "--verify", "--quiet", text + "^{commit}",
        check=False)
    if result.returncode != 0:
        return ""
    return result.stdout.decode("utf-8", "replace").strip()


def _resolve_named_ref(repo, name):
    value = _text(name, 300)
    if not value:
        return "", ""
    candidates = [value]
    if not value.startswith("refs/"):
        candidates.extend([
            "refs/heads/" + value,
            "refs/remotes/" + value,
            "refs/remotes/origin/" + value,
        ])
    for candidate in candidates:
        commit = _rev_parse(repo, candidate)
        if commit:
            return candidate, commit
    return "", ""


def _current_branch(repo):
    result = _git(repo, "symbolic-ref", "--short", "-q", "HEAD",
                  check=False)
    return result.stdout.decode("utf-8", "replace").strip()


def _branch_ref(repo, branch):
    return _rev_parse(repo, "refs/heads/" + _text(branch, 300))


def _validate_branch_name(repo, branch):
    branch = _text(branch, 300)
    if not branch:
        raise MigrationError("branch name is required",
                             "migration_branch_invalid", 400)
    result = _git(repo, "check-ref-format", "--branch", branch,
                  check=False)
    if result.returncode != 0:
        raise MigrationError("branch name is invalid",
                             "migration_branch_invalid", 400)
    return branch


def _resolve_export_base(repo, explicit, current_branch):
    explicit = _text(explicit, 300)
    if explicit and explicit.upper() != "HEAD":
        ref, commit = _resolve_named_ref(repo, explicit)
        if not commit:
            raise MigrationError(
                "base branch does not exist: " + explicit,
                "migration_base_branch_missing", 409)
        return explicit, ref, commit
    candidates = []
    upstream = _git(
        repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name",
        "@{upstream}", check=False)
    if upstream.returncode == 0:
        name = upstream.stdout.decode("utf-8", "replace").strip()
        if name:
            candidates.append(name)
    if current_branch:
        candidates.append("origin/" + current_branch)
    candidates.extend(["origin/main", "origin/master", "main", "master"])
    seen = set()
    for candidate in candidates:
        if candidate in seen:
            continue
        seen.add(candidate)
        ref, commit = _resolve_named_ref(repo, candidate)
        if commit:
            return candidate, ref, commit
    return "", "", ""


def _untracked_paths(repo):
    result = _git(
        repo, "ls-files", "--others", "--exclude-standard", "-z")
    raw = result.stdout
    rows = []
    for item in raw.split(b"\0"):
        if not item:
            continue
        try:
            rel = item.decode("utf-8")
        except UnicodeDecodeError:
            raise MigrationError(
                "untracked file path is not valid UTF-8",
                "migration_unsupported_file", 409)
        pure = Path(rel)
        if pure.is_absolute() or ".." in pure.parts:
            raise MigrationError(
                "unsafe untracked file path",
                "migration_unsupported_file", 409)
        rows.append(rel)
    return rows


def _collect_untracked(repo):
    paths = _untracked_paths(repo)
    if len(paths) > MAX_UNTRACKED_FILES:
        raise MigrationError(
            "too many untracked files to migrate",
            "migration_payload_too_large", 413,
            details={"count": len(paths), "limit": MAX_UNTRACKED_FILES})
    total = 0
    out = []
    for rel in paths:
        target = repo / rel
        try:
            stat = os.lstat(target)
        except OSError as exc:
            raise MigrationError(
                "untracked file could not be read: " + rel[:200],
                "migration_git_failed", 409, details={"path": rel})
        if os.path.islink(target) or not os.path.isfile(target):
            raise MigrationError(
                "symlinks and special files are not supported: " + rel[:200],
                "migration_unsupported_file", 409, details={"path": rel})
        if stat.st_size > MAX_UNTRACKED_FILE_BYTES:
            raise MigrationError(
                "untracked file is too large: " + rel[:200],
                "migration_payload_too_large", 413, details={"path": rel})
        total += stat.st_size
        if total > MAX_UNTRACKED_TOTAL_BYTES:
            raise MigrationError(
                "untracked files exceed the package size limit",
                "migration_payload_too_large", 413)
        content = target.read_bytes()
        if b"\0" not in content:
            text = content.decode("utf-8", "replace")
            if _high_confidence_secret(text):
                raise MigrationError(
                    "a sensitive value was detected in an untracked file",
                    "migration_sensitive_change_detected", 409,
                    details={"path": rel})
        out.append({
            "path": rel,
            "contentBase64": base64.b64encode(content).decode("ascii"),
            "executable": bool(stat.st_mode & 0o111),
            "size": len(content),
        })
    return out


def _export_git_changes(repo_input, base_branch):
    repo = _repo_root(repo_input)
    branch = _validate_branch_name(repo, _current_branch(repo))
    head_commit = _rev_parse(repo, "HEAD")
    if not head_commit:
        raise MigrationError(
            "repository has no commits to migrate",
            "migration_repo_invalid", 409)
    base_name, base_ref, base_commit = _resolve_export_base(
        repo, base_branch, branch)
    if base_commit:
        _git(repo, "merge-base", "--is-ancestor", base_commit, head_commit)
        ahead = int(_git(
            repo, "rev-list", "--count",
            "%s..%s" % (base_commit, head_commit)
        ).stdout.decode("utf-8", "replace").strip() or "0")
    else:
        ahead = int(_git(
            repo, "rev-list", "--count", head_commit
        ).stdout.decode("utf-8", "replace").strip() or "0")
    if ahead > MAX_AHEAD_COMMITS:
        raise MigrationError(
            "too many unpushed commits to migrate",
            "migration_payload_too_large", 413,
            details={"commits": ahead, "limit": MAX_AHEAD_COMMITS})

    if ahead:
        diff_args = [
            "log", "-p", "--no-ext-diff", "--unified=0", "--format=",
            ("%s..%s" % (base_commit, head_commit)) if base_commit
            else head_commit,
        ]
        history_diff = _git(repo, *diff_args).stdout.decode(
            "utf-8", "replace")
        if _high_confidence_secret(history_diff):
            raise MigrationError(
                "a sensitive value was detected in unpushed commits",
                "migration_sensitive_history_detected", 409)

    staged = _git(
        repo, "diff", "--cached", "--binary", "--full-index", "HEAD", "--"
    ).stdout
    unstaged = _git(
        repo, "diff", "--binary", "--full-index", "--"
    ).stdout
    for label, patch in (("staged", staged), ("unstaged", unstaged)):
        if len(patch) > MAX_PATCH_BYTES:
            raise MigrationError(
                "%s patch exceeds the package size limit" % label,
                "migration_payload_too_large", 413)
        if patch and _high_confidence_secret(
                patch.decode("utf-8", "replace")):
            raise MigrationError(
                "a sensitive value was detected in uncommitted changes",
                "migration_sensitive_change_detected", 409)
    untracked = _collect_untracked(repo)

    bundle_base64 = ""
    if ahead:
        fd, bundle_name = tempfile.mkstemp(
            prefix="ao-migration-", suffix=".bundle")
        os.close(fd)
        try:
            args = ["bundle", "create", bundle_name, branch]
            if base_commit:
                args.append("^" + base_commit)
            result = _git(repo, *args, check=False)
            if result.returncode != 0 and base_commit:
                result = _git(
                    repo, "bundle", "create", bundle_name,
                    "%s..%s" % (base_commit, head_commit))
            if result.returncode != 0:
                raise MigrationError(
                    "git bundle could not be created",
                    "migration_git_failed", 409)
            bundle = Path(bundle_name).read_bytes()
            if len(bundle) > MAX_BUNDLE_BYTES:
                raise MigrationError(
                    "git bundle exceeds the package size limit",
                    "migration_payload_too_large", 413)
            bundle_base64 = base64.b64encode(bundle).decode("ascii")
        finally:
            try:
                os.unlink(bundle_name)
            except OSError:
                pass

    dirty = bool(
        staged or unstaged or untracked or
        _status_output(repo))
    return {
        "included": True,
        "branch": branch,
        "baseBranch": base_name,
        "baseRef": base_ref,
        "baseCommit": base_commit,
        "headCommit": head_commit,
        "aheadCommits": ahead,
        "dirty": dirty,
        "bundleBase64": bundle_base64,
        "bundleSha256": (
            _sha256_bytes(base64.b64decode(bundle_base64))
            if bundle_base64 else ""),
        "stagedPatchBase64": (
            base64.b64encode(staged).decode("ascii") if staged else ""),
        "unstagedPatchBase64": (
            base64.b64encode(unstaged).decode("ascii") if unstaged else ""),
        "untracked": untracked,
    }


def _load_source_state(state_dir, run_id):
    orch_path = state_dir / "orchestration.json"
    if not orch_path.exists():
        raise MigrationError(
            "source orchestration state was not found",
            "migration_state_not_found", 404)
    data = _read_json_file(
        orch_path, "migration_state_invalid", 409)
    runs = data.get("runs") if isinstance(data.get("runs"), list) else []
    run = next((row for row in runs
                if isinstance(row, dict) and row.get("id") == run_id), None)
    if not run:
        raise MigrationError(
            "run was not found in source state",
            "migration_run_not_found", 404)
    return data, run


def _source_workspace(state_dir, workspace_id):
    path = state_dir / "code-workspaces.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None
    rows = data.get("workspaces") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return None
    return next((
        dict(row) for row in rows
        if isinstance(row, dict) and row.get("id") == workspace_id), None)


def _thread_summaries(queue, messages):
    threads = {}
    for kind, rows in (("queue", queue), ("message", messages)):
        for row in rows:
            if not isinstance(row, dict):
                continue
            thread_id = _text(row.get("threadId"), 120)
            if not thread_id:
                continue
            entry = threads.setdefault(thread_id, {
                "threadId": thread_id,
                "messageIds": [],
                "queueIds": [],
                "count": 0,
                "unreadCount": 0,
                "lastMessageAt": "",
            })
            row_id = _text(row.get("id") or row.get("messageId"), 120)
            if row_id:
                entry["queueIds" if kind == "queue" else "messageIds"].append(
                    row_id)
            entry["count"] += 1
            if not bool(row.get("read")):
                entry["unreadCount"] += 1
            stamp = _text(
                row.get("createdAt") or row.get("updatedAt"), 80)
            if stamp > entry["lastMessageAt"]:
                entry["lastMessageAt"] = stamp
    return sorted(
        threads.values(),
        key=lambda row: (row.get("lastMessageAt") or "",
                         row.get("threadId") or ""),
        reverse=True)


def _package_integrity(package):
    body = {
        key: value for key, value in package.items()
        if key != "integrity"
    }
    return _sha256_json(body)


def export_migration_package(state_dir, run_id, output_path,
                             repo_path="", include_git=True,
                             request_id="", force=False, now=None):
    """Export one run, its offline queue and optional Git changes."""
    state_dir = _state_dir(state_dir)
    run_id = _text(run_id, 120)
    if not run_id:
        raise MigrationError("run id is required",
                             "migration_run_required", 400)
    raw_output = _text(output_path, 1000)
    if not raw_output:
        raise MigrationError("output path is required",
                             "migration_output_required", 400)
    output_path = Path(raw_output).expanduser().resolve()
    if output_path.exists() and not force:
        raise MigrationError(
            "migration package already exists",
            "migration_export_exists", 409,
            details={"path": output_path.name})

    data, run = _load_source_state(state_dir, run_id)
    workspace_id = _text(run.get("workspaceId"), 160)
    workspace_row = _source_workspace(state_dir, workspace_id) or {}
    tasks = [
        row for row in data.get("tasks") or []
        if isinstance(row, dict) and row.get("runId") == run_id]
    dispatches = [
        row for row in data.get("dispatches") or []
        if isinstance(row, dict) and row.get("runId") == run_id]
    messages = [
        row for row in data.get("messages") or []
        if isinstance(row, dict) and row.get("runId") == run_id]
    gates = [
        row for row in data.get("gates") or []
        if isinstance(row, dict) and row.get("runId") == run_id]
    queue = [
        row for row in run.get("messageQueue") or []
        if isinstance(row, dict)]

    redacted_fields = set()
    run_public = _sanitize_row(
        run, RUN_FIELDS, redacted_fields, "run")
    queue_public = [
        _sanitize_row(row, QUEUE_FIELDS, redacted_fields,
                      "queue[%d]" % index)
        for index, row in enumerate(queue)
    ]
    task_public = [
        _sanitize_row(row, TASK_FIELDS, redacted_fields,
                      "tasks[%d]" % index)
        for index, row in enumerate(tasks)
    ]
    dispatch_public = [
        _sanitize_row(row, DISPATCH_FIELDS, redacted_fields,
                      "dispatches[%d]" % index)
        for index, row in enumerate(dispatches)
    ]
    message_public = [
        _sanitize_row(row, MESSAGE_FIELDS, redacted_fields,
                      "messages[%d]" % index)
        for index, row in enumerate(messages)
    ]
    gate_public = [
        _sanitize_row(row, GATE_FIELDS, redacted_fields,
                      "gates[%d]" % index)
        for index, row in enumerate(gates)
    ]
    run_public["messageQueue"] = queue_public

    workspace_meta = {
        "id": workspace_id,
        "name": _text(workspace_row.get("name"), 80),
        "projectMode": (
            "folder" if workspace_row.get("projectMode") == "folder"
            else "git"),
        "base": _text(workspace_row.get("base"), 200),
        "remote": _text(workspace_row.get("remote"), 120),
        "sourcePathIncluded": False,
    }

    git_info = {
        "included": False,
        "branch": "",
        "baseBranch": "",
        "baseRef": "",
        "baseCommit": "",
        "headCommit": "",
        "aheadCommits": 0,
        "dirty": False,
        "bundleBase64": "",
        "bundleSha256": "",
        "stagedPatchBase64": "",
        "unstagedPatchBase64": "",
        "untracked": [],
    }
    if include_git:
        candidate_repo = repo_path or workspace_row.get("path") or ""
        if not candidate_repo:
            raise MigrationError(
                "repository path is required for a Git migration",
                "migration_repo_required", 400)
        git_info = _export_git_changes(
            candidate_repo,
            workspace_row.get("base") or run.get("baseBranch") or "")

    exported_at = _now_iso(now)
    request_id = _text(request_id, 160)
    manifest = {
        "sourceStateId": hashlib.sha256(
            str(state_dir).encode("utf-8")).hexdigest()[:16],
        "runId": run_id,
        "workspaceId": workspace_id,
        "exportedAt": exported_at,
        "requestId": request_id,
        "counts": {
            "tasks": len(task_public),
            "dispatches": len(dispatch_public),
            "messages": len(message_public),
            "queue": len(queue_public),
            "gates": len(gate_public),
            "threads": len(_thread_summaries(
                queue_public, message_public)),
        },
        "git": {
            "included": bool(git_info.get("included")),
            "branch": git_info.get("branch") or "",
            "baseBranch": git_info.get("baseBranch") or "",
            "baseCommit": git_info.get("baseCommit") or "",
            "headCommit": git_info.get("headCommit") or "",
            "aheadCommits": int(git_info.get("aheadCommits") or 0),
            "dirty": bool(git_info.get("dirty")),
            "bundle": bool(git_info.get("bundleBase64")),
            "stagedPatch": bool(git_info.get("stagedPatchBase64")),
            "unstagedPatch": bool(git_info.get("unstagedPatchBase64")),
            "untrackedFiles": len(git_info.get("untracked") or []),
        },
        "redaction": {
            "redactedFields": sorted(redacted_fields),
            "excluded": [
                "credentials", "remote runtime tokens", "raw logs",
                "worker diffs/tests", "absolute source paths",
            ],
        },
    }
    session = {
        "run": run_public,
        "tasks": task_public,
        "dispatches": dispatch_public,
        "messages": message_public,
        "queue": queue_public,
        "gates": gate_public,
        "threads": _thread_summaries(queue_public, message_public),
        "workspace": workspace_meta,
        "git": git_info,
    }
    package = {
        "schema": SCHEMA,
        "schemaVersion": SCHEMA_VERSION,
        "exportedAt": exported_at,
        "manifest": manifest,
        "session": session,
    }
    identity = _sha256_json({
        "schema": SCHEMA,
        "schemaVersion": SCHEMA_VERSION,
        "manifest": manifest,
        "session": session,
    })
    package["migrationId"] = "mig-" + identity[:20]
    package["integrity"] = {
        "algorithm": "sha256",
        "sha256": _package_integrity(package),
    }
    _atomic_write_json(output_path, package)
    return {
        "ok": True,
        "migrationId": package["migrationId"],
        "packageSha256": package["integrity"]["sha256"],
        "output": str(output_path),
        "manifest": manifest,
    }


def _load_and_validate_package(package_path):
    package_path = Path(package_path).expanduser()
    package = _read_json_file(
        package_path, "migration_package_invalid", 400)
    if package.get("schema") != SCHEMA:
        raise MigrationError(
            "migration package schema is not supported",
            "migration_package_invalid", 400)
    version = package.get("schemaVersion")
    if version != SCHEMA_VERSION:
        raise MigrationError(
            "migration package version is not supported",
            "migration_version_unsupported", 409,
            details={"schemaVersion": version,
                     "supportedVersions": [SCHEMA_VERSION]})
    migration_id = _text(package.get("migrationId"), 80)
    if not _MIGRATION_ID_RE.fullmatch(migration_id):
        raise MigrationError(
            "migration id is invalid",
            "migration_package_invalid", 400)
    integrity = package.get("integrity")
    if not isinstance(integrity, dict) or integrity.get(
            "algorithm") != "sha256":
        raise MigrationError(
            "migration package integrity is missing",
            "migration_package_corrupt", 409)
    expected = _text(integrity.get("sha256"), 80)
    actual = _package_integrity(package)
    if not expected or not hmac.compare_digest(expected, actual):
        raise MigrationError(
            "migration package checksum does not match",
            "migration_package_corrupt", 409)
    manifest = package.get("manifest")
    session = package.get("session")
    if not isinstance(manifest, dict) or not isinstance(session, dict):
        raise MigrationError(
            "migration package is missing manifest or session data",
            "migration_package_invalid", 400)
    if not isinstance(session.get("run"), dict):
        raise MigrationError(
            "migration package is missing its run",
            "migration_package_invalid", 400)
    if _text(session["run"].get("id"), 120) != _text(
            manifest.get("runId"), 120):
        raise MigrationError(
            "migration manifest run id does not match session",
            "migration_package_invalid", 400)
    return package, actual, package_path


def _collection(value):
    return [copy.deepcopy(row) for row in value or []
            if isinstance(row, dict)]


def _unique_ids(rows, label):
    seen = set()
    for row in rows:
        ident = _text(row.get("id"), 120)
        if not ident or ident in seen:
            raise MigrationError(
                "%s contains a missing or duplicate id" % label,
                "migration_package_invalid", 400)
        seen.add(ident)
    return seen


def _prepare_queue(queue, imported_at):
    rows = []
    for index, raw in enumerate(_collection(queue)):
        row = _sanitize_row(
            raw, QUEUE_FIELDS, set(), "queue[%d]" % index)
        status = _text(row.get("status"), 20) or "queued"
        if status == "delivering":
            row["recoveredFromStatus"] = "delivering"
            row["recoveredAt"] = imported_at
            row["status"] = "queued"
            for key in (
                    "deliveredAt", "deliveryStartedAt", "deliveryAction",
                    "deliveredToDispatchId", "deliveryDispatchId",
                    "deliveryTaskId"):
                row[key] = ""
        elif status == "queued":
            row["status"] = "queued"
        row["read"] = bool(row.get("read"))
        row["text"] = remote_hosts.redact_text(row.get("text") or "")
        row["readAt"] = _text(row.get("readAt"), 80)
        row["readBy"] = _text(row.get("readBy"), 160)
        rows.append(row)
    return rows


def _prepare_import_run(raw_run, imported_at, migration_id, package_sha):
    run = _sanitize_row(
        raw_run, RUN_FIELDS, set(), "run")
    run["messageQueue"] = []
    source_status = _text(run.get("status"), 40) or "paused"
    run["migratedSourceStatus"] = source_status
    if source_status == "done":
        run["status"] = "done"
    else:
        run["status"] = "paused"
    run["auto"] = False
    run["coordinatorEvents"] = []
    run["coordinatorPending"] = ""
    run["coordinatorRequests"] = {}
    run["coordinatorSessionId"] = ""
    run["coordinatorSessionStartedAt"] = ""
    run["coordinatorSessionEndedAt"] = ""
    run["coordinatorSessionReason"] = ""
    run["coordinatorSessionMessageId"] = ""
    run["coordinatorSessionRequestId"] = ""
    run["coordinatorSessionStatus"] = ""
    run["coordinatorSessionExitCode"] = None
    run["coordinatorSessionTimedOut"] = False
    run["coordinatorSessionActive"] = False
    run["coordinatorSessionLogCursor"] = 0
    run["coordinatorAgentSessionId"] = ""
    run["coordinatorAgentSessionResumed"] = False
    run["coordinatorStatus"] = (
        "paused" if run.get("mode") == "coordinator" and
        run.get("status") != "done" else "idle")
    run["messageQueue"] = _prepare_queue(
        raw_run.get("messageQueue") or [], imported_at)
    run["migrationId"] = migration_id
    run["migrationPackageSha256"] = package_sha
    run["migratedAt"] = imported_at
    return run


def _prepare_import_tasks(raw_tasks, dispatch_ids, imported_at):
    tasks = [
        _sanitize_row(row, TASK_FIELDS, set(), "tasks[%d]" % index)
        for index, row in enumerate(_collection(raw_tasks))
    ]
    by_id = {row.get("id"): row for row in tasks}
    for row in tasks:
        deps = row.get("deps")
        row["deps"] = deps if isinstance(deps, list) else []
        raw_dispatch_ids = row.get("dispatchIds")
        raw_dispatch_ids = (
            raw_dispatch_ids if isinstance(raw_dispatch_ids, list) else [])
        ids = [
            _text(item, 120) for item in raw_dispatch_ids
            if _text(item, 120) in dispatch_ids]
        row["dispatchIds"] = ids
        status = _text(row.get("status"), 40) or "pending"
        if status in ("dispatched", "racing"):
            deps_ready = all(
                (by_id.get(dep) or {}).get("status") == "done"
                for dep in row.get("deps") or [])
            row["migratedFromStatus"] = status
            row["status"] = "ready" if deps_ready else "pending"
        row["updatedAt"] = row.get("updatedAt") or imported_at
    return tasks


def _prepare_import_dispatches(raw_dispatches, imported_at):
    rows = [
        _sanitize_row(
            row, DISPATCH_FIELDS, set(), "dispatches[%d]" % index)
        for index, row in enumerate(_collection(raw_dispatches))
    ]
    active = {"queued", "starting", "running", "idle", "waiting",
              "waiting_input", "waiting_approval"}
    for row in rows:
        for key in list(row.keys()):
            if key in (
                    "codeRunId", "runnerRunId", "worktree", "diff", "tests",
                    "remoteJobId", "remoteRunId", "remoteTaskId",
                    "remoteCodeRunId", "remoteEvents", "remoteOutputTail",
                    "remoteCodeRun", "toolCalls", "token"):
                row.pop(key, None)
        status = _text(row.get("status"), 40) or "failed"
        if status in active:
            row["migratedFromStatus"] = status
            row["status"] = "superseded"
            row["outcome"] = "superseded"
            row["summary"] = (
                row.get("summary") or
                "Migrated offline; active worker was not restarted")
            row["endedAt"] = row.get("endedAt") or imported_at
            row["worktreeState"] = "not_migrated"
        row["remoteStatus"] = _text(row.get("remoteStatus"), 40)
    return rows


def _prepare_messages(raw_messages, run_id, imported_at):
    rows = [
        _sanitize_row(
            row, MESSAGE_FIELDS, set(), "messages[%d]" % index)
        for index, row in enumerate(_collection(raw_messages))
    ]
    for row in rows:
        row["runId"] = run_id
        row["read"] = bool(row.get("read"))
        if "subject" in row:
            row["subject"] = remote_hosts.redact_text(
                row.get("subject") or "")[:500]
        if "body" in row:
            row["body"] = remote_hosts.redact_text(
                row.get("body") or "")[:MAX_TEXT]
        row["createdAt"] = row.get("createdAt") or imported_at
    return rows


def _prepare_gates(raw_gates, imported_at):
    rows = [
        _sanitize_row(
            row, GATE_FIELDS, set(), "gates[%d]" % index)
        for index, row in enumerate(_collection(raw_gates))
    ]
    for row in rows:
        row["question"] = remote_hosts.redact_text(
            row.get("question") or "")[:2000]
        row["resolution"] = remote_hosts.redact_text(
            row.get("resolution") or "")[:4000]
        row["createdAt"] = row.get("createdAt") or imported_at
    return rows


def _validate_session_graph(run, tasks, dispatches, messages, queue, gates):
    run_id = _text(run.get("id"), 120)
    if not run_id:
        raise MigrationError("imported run id is missing",
                             "migration_package_invalid", 400)
    task_ids = _unique_ids(tasks, "tasks")
    dispatch_ids = _unique_ids(dispatches, "dispatches")
    _unique_ids(messages, "messages")
    _unique_ids(queue, "queue")
    _unique_ids(gates, "gates")
    for row in tasks:
        if _text(row.get("runId"), 120) != run_id:
            raise MigrationError(
                "task belongs to another run",
                "migration_package_invalid", 400)
        missing = [
            dep for dep in row.get("deps") or []
            if dep not in task_ids]
        if missing:
            raise MigrationError(
                "task dependency is missing from migration package",
                "migration_package_invalid", 400)
    for row in dispatches:
        if (_text(row.get("runId"), 120) != run_id or
                _text(row.get("taskId"), 120) not in task_ids):
            raise MigrationError(
                "dispatch references a missing task or run",
                "migration_package_invalid", 400)
    for row in messages:
        if _text(row.get("runId"), 120) != run_id:
            raise MigrationError(
                "message belongs to another run",
                "migration_package_invalid", 400)
    for row in queue:
        row["runId"] = run_id
        target = _text(row.get("target"), 80)
        if (target and target != "coordinator" and
                row.get("targetType") == "worker" and
                target not in dispatch_ids):
            raise MigrationError(
                "queued message references a missing worker dispatch",
                "migration_package_invalid", 400)
    for row in gates:
        if (_text(row.get("runId"), 120) != run_id or
                _text(row.get("taskId"), 120) not in task_ids):
            raise MigrationError(
                "gate references a missing task or run",
                "migration_package_invalid", 400)


def _existing_state_conflicts(orch_data, workspace_data, run_id, tasks,
                              dispatches, messages, gates):
    existing_run = next((
        row for row in orch_data.get("runs") or []
        if isinstance(row, dict) and row.get("id") == run_id), None)
    if existing_run:
        return "run", existing_run
    import_ids = {
        "tasks": {row.get("id") for row in tasks},
        "dispatches": {row.get("id") for row in dispatches},
        "messages": {row.get("id") for row in messages},
        "gates": {row.get("id") for row in gates},
    }
    for key in ("tasks", "dispatches", "messages", "gates"):
        existing = {
            row.get("id") for row in orch_data.get(key) or []
            if isinstance(row, dict)}
        duplicate = import_ids[key] & existing
        if duplicate:
            raise MigrationError(
                "migration id collides with existing %s" % key,
                "migration_state_conflict", 409,
                details={"collection": key,
                         "count": len(duplicate)})
    return "", None


def _decode_b64(value, label, limit):
    raw = _text(value, limit * 2 + 100)
    if not raw:
        return b""
    try:
        decoded = base64.b64decode(raw, validate=True)
    except (ValueError, TypeError):
        raise MigrationError(
            "%s is not valid base64" % label,
            "migration_package_invalid", 400)
    if len(decoded) > limit:
        raise MigrationError(
            "%s exceeds the package size limit" % label,
            "migration_payload_too_large", 413)
    return decoded


def _write_temp_file(temp_dir, name, content):
    path = Path(temp_dir) / name
    fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(content)
    return path


def _tracked_paths(repo, env=None):
    result = _git(repo, "ls-files", "-z", env=env)
    return {
        item.decode("utf-8", "surrogateescape")
        for item in result.stdout.split(b"\0") if item
    }


def _preflight_untracked_paths(untracked, tracked):
    tracked_folded = {path.lower(): path for path in tracked}
    seen = set()
    for item in untracked:
        rel = _text(item.get("path"), 1000)
        pure = Path(rel)
        if not rel or pure.is_absolute() or ".." in pure.parts:
            raise MigrationError(
                "unsafe untracked file path in package",
                "migration_package_invalid", 400)
        folded = rel.lower()
        if folded in seen or folded in tracked_folded:
            raise MigrationError(
                "untracked file conflicts with an existing path: " + rel,
                "migration_path_conflict", 409, details={"path": rel})
        for parent in pure.parents:
            if str(parent) == ".":
                continue
            if str(parent).lower() in tracked_folded:
                raise MigrationError(
                    "untracked file parent is a tracked file: " + rel,
                    "migration_path_conflict", 409, details={"path": rel})
        seen.add(folded)
        for existing in tracked_folded:
            if existing.startswith(folded + "/"):
                raise MigrationError(
                    "untracked file conflicts with tracked children: " + rel,
                    "migration_path_conflict", 409, details={"path": rel})


def _preflight_patch(repo, final_head, staged, unstaged, temp_dir):
    temp_index = Path(temp_dir) / "import.index"
    env = {"GIT_INDEX_FILE": str(temp_index)}
    _git(repo, "read-tree", final_head, env=env)
    staged_path = ""
    unstaged_path = ""
    if staged:
        path = _write_temp_file(temp_dir, "staged.patch", staged)
        staged_path = str(path)
        _git(repo, "apply", "--cached", "--check", "--binary",
             "--whitespace=nowarn", path, env=env)
        _git(repo, "apply", "--cached", "--binary",
             "--whitespace=nowarn", path, env=env)
    if unstaged:
        path = _write_temp_file(temp_dir, "unstaged.patch", unstaged)
        unstaged_path = str(path)
        _git(repo, "apply", "--cached", "--check", "--binary",
             "--whitespace=nowarn", path, env=env)
    tracked = _tracked_paths(repo, env=env)
    return staged_path, unstaged_path, tracked


def _preflight_git_import(repo_input, git_session, temp_dir):
    git_session = git_session if isinstance(git_session, dict) else {}
    repo = _repo_root(repo_input)
    if _status_output(repo):
        raise MigrationError(
            "target repository has uncommitted changes",
            "migration_repo_dirty", 409)
    branch = _validate_branch_name(
        repo, _text(git_session.get("branch"), 300))
    base_branch = _text(git_session.get("baseBranch"), 300)
    base_commit = _text(git_session.get("baseCommit"), 80)
    head_commit = _text(git_session.get("headCommit"), 80)
    bundle = _decode_b64(
        git_session.get("bundleBase64"), "git bundle", MAX_BUNDLE_BYTES)
    staged = _decode_b64(
        git_session.get("stagedPatchBase64"), "staged patch",
        MAX_PATCH_BYTES)
    unstaged = _decode_b64(
        git_session.get("unstagedPatchBase64"), "unstaged patch",
        MAX_PATCH_BYTES)
    untracked = []
    for item in _collection(git_session.get("untracked")):
        prepared = dict(item)
        prepared["_content"] = _decode_b64(
            prepared.get("contentBase64"), "untracked file",
            MAX_UNTRACKED_FILE_BYTES)
        untracked.append(prepared)
    planned_bundle_sha = _text(git_session.get("bundleSha256"), 80)
    if bundle and planned_bundle_sha and not hmac.compare_digest(
            planned_bundle_sha, _sha256_bytes(bundle)):
        raise MigrationError(
            "git bundle checksum does not match",
            "migration_package_corrupt", 409)
    if not (bundle or staged or unstaged or untracked):
        final_head = head_commit or base_commit or _rev_parse(repo, "HEAD")
        return {
            "repo": repo,
            "branch": branch,
            "baseBranch": base_branch,
            "baseCommit": base_commit,
            "headCommit": final_head,
            "bundle": False,
            "stagedPath": "",
            "unstagedPath": "",
            "untracked": [],
            "reuseBranch": _branch_ref(repo, branch) == final_head,
            "createBranch": _branch_ref(repo, branch) != final_head,
        }

    if base_branch:
        _, base_branch_commit = _resolve_named_ref(repo, base_branch)
        if not base_branch_commit:
            raise MigrationError(
                "base branch does not exist in target repository",
                "migration_base_branch_missing", 409,
                details={"baseBranch": base_branch})
        if base_commit:
            if not _rev_parse(repo, base_commit):
                raise MigrationError(
                    "base commit does not exist in target repository",
                    "migration_base_missing", 409)
            ancestor = _git(
                repo, "merge-base", "--is-ancestor", base_commit,
                base_branch_commit, check=False)
            if ancestor.returncode != 0:
                raise MigrationError(
                    "base commit is not reachable from target base branch",
                    "migration_base_mismatch", 409)
    elif base_commit and not _rev_parse(repo, base_commit):
        raise MigrationError(
            "base commit does not exist in target repository",
            "migration_base_missing", 409)

    if bundle:
        if not head_commit:
            raise MigrationError(
                "migration bundle is missing its head commit",
                "migration_package_invalid", 400)
        bundle_file = _write_temp_file(temp_dir, "repo.bundle", bundle)
        heads = _git(
            repo, "bundle", "list-heads", bundle_file).stdout.decode(
                "utf-8", "replace").splitlines()
        listed = [line.split()[0] for line in heads if line.split()]
        if not listed or head_commit not in listed:
            raise MigrationError(
                "git bundle head does not match package manifest",
                "migration_package_corrupt", 409)
        _git(repo, "bundle", "verify", bundle_file)
        _git(repo, "bundle", "unbundle", bundle_file)
        if not _rev_parse(repo, head_commit):
            raise MigrationError(
                "git bundle did not contain its declared head",
                "migration_git_failed", 409)
        if base_commit:
            ancestor = _git(
                repo, "merge-base", "--is-ancestor", base_commit,
                head_commit, check=False)
            if ancestor.returncode != 0:
                raise MigrationError(
                    "bundle head is not based on the declared base",
                    "migration_base_mismatch", 409)
        final_head = head_commit
    else:
        final_head = base_commit or head_commit or _rev_parse(repo, "HEAD")
        if not final_head or not _rev_parse(repo, final_head):
            raise MigrationError(
                "target commit for migration was not found",
                "migration_base_missing", 409)

    existing_branch_commit = _branch_ref(repo, branch)
    if existing_branch_commit:
        if bundle:
            raise MigrationError(
                "target branch already exists: " + branch,
                "migration_branch_conflict", 409,
                details={"branch": branch})
        if existing_branch_commit != final_head:
            raise MigrationError(
                "target branch points at a different commit: " + branch,
                "migration_branch_conflict", 409,
                details={"branch": branch})
        reuse_branch = True
    else:
        reuse_branch = False
    if reuse_branch and _current_branch(repo) != branch:
        raise MigrationError(
            "target branch exists but is not checked out",
            "migration_branch_conflict", 409,
            details={"branch": branch})

    staged_path, unstaged_path, tracked = _preflight_patch(
        repo, final_head, staged, unstaged, temp_dir)
    _preflight_untracked_paths(untracked, tracked)
    return {
        "repo": repo,
        "branch": branch,
        "baseBranch": base_branch,
        "baseCommit": base_commit,
        "headCommit": final_head,
        "bundle": bool(bundle),
        "stagedPath": staged_path,
        "unstagedPath": unstaged_path,
        "untracked": untracked,
        "reuseBranch": reuse_branch,
        "createBranch": not reuse_branch,
    }


def _apply_git_import(plan):
    if not plan:
        return
    repo = plan.get("repo")
    if not repo:
        return
    branch = plan.get("branch") or ""
    head = plan.get("headCommit") or ""
    if plan.get("createBranch"):
        if not branch or not head:
            raise MigrationError(
                "cannot create target migration branch",
                "migration_branch_invalid", 409)
        existing = _branch_ref(repo, branch)
        if existing:
            raise MigrationError(
                "target branch already exists: " + branch,
                "migration_branch_conflict", 409)
        _git(repo, "checkout", "-b", branch, head)
    elif branch and _current_branch(repo) != branch:
        raise MigrationError(
            "target branch exists but is not checked out",
            "migration_branch_conflict", 409)
    if plan.get("stagedPath"):
        _git(repo, "apply", "--binary", "--index", "--whitespace=nowarn",
             plan["stagedPath"])
    if plan.get("unstagedPath"):
        _git(repo, "apply", "--binary", "--whitespace=nowarn",
             plan["unstagedPath"])
    for item in plan.get("untracked") or []:
        rel = _text(item.get("path"), 1000)
        content = item.get("_content")
        if not isinstance(content, bytes):
            raise MigrationError(
                "untracked file content was not prepared",
                "migration_package_invalid", 400)
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(target), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        if item.get("executable"):
            os.chmod(target, 0o755)


def _workspace_plan(state_dir, workspace_meta, repo, run_id):
    workspace_meta = workspace_meta if isinstance(workspace_meta, dict) else {}
    workspace_id = _text(workspace_meta.get("id"), 160)
    if not workspace_id:
        return None
    project_mode = (
        "folder" if workspace_meta.get("projectMode") == "folder"
        else "git")
    target_path = str(repo) if repo else ""
    if not target_path:
        existing = _source_workspace(state_dir, workspace_id)
        target_path = _text((existing or {}).get("path"), 1000)
    if project_mode == "git" and not target_path:
        raise MigrationError(
            "workspace repository path is required",
            "migration_repo_required", 400)
    workspace_file = state_dir / "code-workspaces.json"
    store = code_workspace.CodeWorkspaceStore(state_dir)
    with store.lock:
        existing = next((
            row for row in store.data.get("workspaces") or []
            if isinstance(row, dict) and row.get("id") == workspace_id), None)
        if existing:
            existing_path = str(Path(
                str(existing.get("path") or "")).expanduser().resolve())
            want_path = str(Path(target_path).expanduser().resolve()) if (
                target_path) else ""
            if ((existing.get("projectMode") or "git") != project_mode or
                    (want_path and existing_path != want_path)):
                raise MigrationError(
                    "workspace id already exists with different settings",
                    "migration_workspace_conflict", 409)
            return None
        if target_path:
            want_path = str(Path(target_path).expanduser().resolve())
            duplicate = next((
                row for row in store.data.get("workspaces") or []
                if isinstance(row, dict) and
                str(Path(str(row.get("path") or "")).expanduser().resolve())
                == want_path), None)
            if duplicate:
                raise MigrationError(
                    "target repository is already registered to another "
                    "workspace",
                    "migration_workspace_conflict", 409)
        row = {
            "id": workspace_id,
            "projectMode": project_mode,
            "name": _text(
                workspace_meta.get("name"), 80) or
                Path(target_path).name or "Migrated project",
            "path": target_path,
            "base": _text(workspace_meta.get("base"), 200) or "main",
            "remote": _text(workspace_meta.get("remote"), 120) or "origin",
            "createdAt": _now_iso(),
            "updatedAt": _now_iso(),
        }
    return store, row


def import_migration_package(state_dir, package_path, repo_path="",
                             request_id="", now=None):
    """Import a migration package into an explicit target state."""
    state_dir = _state_dir(state_dir)
    package, package_sha, package_path = _load_and_validate_package(
        package_path)
    manifest = package["manifest"]
    session_data = package["session"]
    migration_id = package["migrationId"]
    effective_request = _text(
        request_id or manifest.get("requestId") or migration_id, 160)
    imported_at = _now_iso(now)

    with _migration_lock(state_dir):
        ledger = _load_ledger(state_dir)
        duplicate = _find_ledger_record(
            ledger, migration_id, effective_request, package_sha)
        if duplicate:
            return {
                "ok": True,
                "duplicate": True,
                "status": "already_imported",
                "migrationId": migration_id,
                "requestId": duplicate.get("requestId") or effective_request,
                "runId": duplicate.get("runId") or "",
                "importedAt": duplicate.get("importedAt") or "",
                "counts": duplicate.get("counts") or {},
            }

        orch_path = state_dir / "orchestration.json"
        orch = orchestration.OrchestrationStore(orch_path)
        run_id = _text(session_data["run"].get("id"), 120)
        raw_tasks = _collection(session_data.get("tasks"))
        raw_dispatches = _collection(session_data.get("dispatches"))
        raw_messages = _collection(session_data.get("messages"))
        raw_queue = _collection(session_data.get("queue"))
        raw_gates = _collection(session_data.get("gates"))

        existing_run = next((
            row for row in orch.data.get("runs") or []
            if isinstance(row, dict) and row.get("id") == run_id), None)
        if existing_run:
            if (existing_run.get("migrationId") == migration_id and
                    existing_run.get("migrationPackageSha256") ==
                    package_sha):
                record = {
                    "migrationId": migration_id,
                    "requestId": effective_request,
                    "packageSha256": package_sha,
                    "runId": run_id,
                    "importedAt": imported_at,
                    "counts": manifest.get("counts") or {},
                }
                _record_ledger(state_dir, ledger, record)
                return {
                    "ok": True,
                    "duplicate": True,
                    "status": "already_imported",
                    "migrationId": migration_id,
                    "requestId": effective_request,
                    "runId": run_id,
                    "importedAt": existing_run.get("migratedAt") or "",
                    "counts": manifest.get("counts") or {},
                }
            raise MigrationError(
                "target state already contains a different run with this id",
                "migration_run_conflict", 409)

        _existing_state_conflicts(
            orch.data, {}, run_id, raw_tasks, raw_dispatches,
            raw_messages, raw_gates)

        git_session = session_data.get("git") or {}
        git_required = bool(
            isinstance(git_session, dict) and
            git_session.get("included"))

        with tempfile.TemporaryDirectory(prefix="ao-migration-import-") as temp:
            if git_required:
                resolved_repo = _text(repo_path, 1000)
                if not resolved_repo:
                    existing_ws = _source_workspace(
                        state_dir, _text(
                            (session_data.get("workspace") or {}).get("id"),
                            160))
                    resolved_repo = _text(
                        (existing_ws or {}).get("path"), 1000)
                if not resolved_repo:
                    raise MigrationError(
                        "target repository path is required",
                        "migration_repo_required", 400)
                git_plan = _preflight_git_import(
                    resolved_repo, git_session, temp)
                repo_root = git_plan.get("repo")
            else:
                git_plan = None
                repo_root = _text(repo_path, 1000)
                if repo_root:
                    repo_root = _repo_root(repo_root)

            workspace_plan = _workspace_plan(
                state_dir, session_data.get("workspace"), repo_root, run_id)

            queue_ready = _prepare_queue(raw_queue, imported_at)
            run_ready = _prepare_import_run(
                session_data["run"], imported_at, migration_id, package_sha)
            run_ready["messageQueue"] = queue_ready
            dispatch_ready = _prepare_import_dispatches(
                raw_dispatches, imported_at)
            dispatch_ids = {
                row.get("id") for row in dispatch_ready if row.get("id")}
            tasks_ready = _prepare_import_tasks(
                raw_tasks, dispatch_ids, imported_at)
            messages_ready = _prepare_messages(
                raw_messages, run_id, imported_at)
            gates_ready = _prepare_gates(raw_gates, imported_at)
            _validate_session_graph(
                run_ready, tasks_ready, dispatch_ready, messages_ready,
                queue_ready, gates_ready)

            if git_plan:
                _apply_git_import(git_plan)

            if workspace_plan:
                workspace_store, workspace_row = workspace_plan
                with workspace_store.lock:
                    workspace_store.data.setdefault(
                        "workspaces", []).append(workspace_row)
                    workspace_store._save()

            with orch.lock:
                orch.data.setdefault("runs", []).append(run_ready)
                orch.data.setdefault("tasks", []).extend(tasks_ready)
                orch.data.setdefault("dispatches", []).extend(
                    dispatch_ready)
                orch.data.setdefault("messages", []).extend(messages_ready)
                orch.data.setdefault("gates", []).extend(gates_ready)
                orch._save()

        counts = {
            "tasks": len(tasks_ready),
            "dispatches": len(dispatch_ready),
            "messages": len(messages_ready),
            "queue": len(queue_ready),
            "unreadQueue": sum(
                1 for row in queue_ready if not row.get("read")),
            "threads": len(_thread_summaries(
                queue_ready, messages_ready)),
            "gates": len(gates_ready),
        }
        record = {
            "migrationId": migration_id,
            "requestId": effective_request,
            "packageSha256": package_sha,
            "runId": run_id,
            "importedAt": imported_at,
            "counts": counts,
        }
        _record_ledger(state_dir, ledger, record)
        return {
            "ok": True,
            "duplicate": False,
            "status": "imported",
            "migrationId": migration_id,
            "requestId": effective_request,
            "runId": run_id,
            "importedAt": imported_at,
            "paused": run_ready.get("status") == "paused",
            "autoStarted": False,
            "counts": counts,
            "git": {
                "included": git_required,
                "branch": _text(git_session.get("branch"), 300),
                "headCommit": _text(git_session.get("headCommit"), 80),
                "bundleApplied": bool(
                    (git_plan or {}).get("bundle")),
                "stagedPatchApplied": bool(
                    (git_plan or {}).get("stagedPath")),
                "unstagedPatchApplied": bool(
                    (git_plan or {}).get("unstagedPath")),
                "untrackedFiles": len(
                    (git_plan or {}).get("untracked") or []),
            },
        }


def _build_cli():
    parser = argparse.ArgumentParser(
        description="Agent Office migration package helper")
    sub = parser.add_subparsers(dest="command", required=True)

    export = sub.add_parser("export", help="export one run and optional Git changes")
    export.add_argument("--state", required=True)
    export.add_argument("--run-id", required=True)
    export.add_argument("--out", required=True)
    export.add_argument("--repo", default="")
    export.add_argument("--request-id", default="")
    export.add_argument("--no-git", action="store_true")
    export.add_argument("--force", action="store_true")

    imp = sub.add_parser("import", help="import a migration package")
    imp.add_argument("--state", required=True)
    imp.add_argument("--package", required=True)
    imp.add_argument("--repo", default="")
    imp.add_argument("--request-id", default="")
    return parser


def main(argv=None):
    args = _build_cli().parse_args(argv)
    try:
        if args.command == "export":
            result = export_migration_package(
                args.state, args.run_id, args.out, repo_path=args.repo,
                include_git=not args.no_git,
                request_id=args.request_id, force=args.force)
        else:
            result = import_migration_package(
                args.state, args.package, repo_path=args.repo,
                request_id=args.request_id)
    except MigrationError as exc:
        print(json.dumps(
            exc.public(), ensure_ascii=False, indent=2), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
