#!/usr/bin/env python3
"""Bounded local state and log retention for Agent Office.

The module is intentionally independent from bridge.py so callers can run it
at startup, from a timer, or from an operator command.  It never deletes
orchestration rows: archived state is written atomically to a private archive
file before the live file is replaced, logs are rotated with bounded backups,
and old logs are packed into a verified private ``.tar.gz`` before the
originals are removed.
"""
from __future__ import annotations

import datetime
import errno
import fnmatch
import json
import os
import shutil
import sqlite3
import stat
import tarfile
import tempfile

import data_governance
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Tuple


ORCHESTRATION_FILE = "orchestration.json"
ARCHIVE_DIR_NAME = "archive"
ARCHIVE_VERSION = 1

DEFAULT_KEEP_RUNS = 80
DEFAULT_KEEP_TASKS = 2000
DEFAULT_KEEP_DISPATCHES = 2000
DEFAULT_KEEP_MESSAGES = 5000
DEFAULT_KEEP_QUEUE = 5000
DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024
DEFAULT_LOG_BACKUPS = 3
DEFAULT_LOG_PATTERNS = ("*.log",)
DEFAULT_LOG_KEEP_FILES = 120
DEFAULT_LOG_ARCHIVE_DAYS = 14
DEFAULT_ARCHIVE_KEEP_COUNT = 20
DEFAULT_ARCHIVE_MAX_AGE_DAYS = 60
DEFAULT_BACKUP_KEEP_UPDATER = 1
DEFAULT_BACKUP_KEEP_OTHERS = 3
DEFAULT_BACKUP_MAX_AGE_DAYS = 14
DEFAULT_BRIDGE_STATE_MAX_AGE_DAYS = 7
DEFAULT_EVIDENCE_KEEP_DAYS = 14
DEFAULT_APPROVAL_LOG_ARCHIVE_DAYS = 7
DEFAULT_APPROVAL_WORKTREE_ARCHIVE_DAYS = 14
MAX_ARCHIVE_KEEP_COUNT = 500
MAX_ARCHIVE_MAX_AGE_DAYS = 3650
MAX_BACKUP_KEEP_UPDATER = 10
MAX_BACKUP_KEEP_OTHERS = 50
MAX_BACKUP_MAX_AGE_DAYS = 3650
MAX_BRIDGE_STATE_MAX_AGE_DAYS = 365
MAX_EVIDENCE_KEEP_DAYS = 3650
MAX_APPROVAL_ARCHIVE_DAYS = 365
MAX_LOG_FILES = 500
APPROVAL_WORKTREE_EXCLUDED_NAMES = frozenset({
    "node_modules", "__pycache__", ".vite", "dist", ".git",
})

DEFAULT_POLICY = {
    "keepRuns": DEFAULT_KEEP_RUNS,
    "keepTasks": DEFAULT_KEEP_TASKS,
    "keepDispatches": DEFAULT_KEEP_DISPATCHES,
    "keepMessages": DEFAULT_KEEP_MESSAGES,
    "keepQueue": DEFAULT_KEEP_QUEUE,
    "logMaxBytes": DEFAULT_LOG_MAX_BYTES,
    "logBackups": DEFAULT_LOG_BACKUPS,
    "logPatterns": DEFAULT_LOG_PATTERNS,
    "maxLogFiles": MAX_LOG_FILES,
    "logKeepFiles": DEFAULT_LOG_KEEP_FILES,
    "logArchiveDays": DEFAULT_LOG_ARCHIVE_DAYS,
    "archiveKeepCount": DEFAULT_ARCHIVE_KEEP_COUNT,
    "archiveMaxAgeDays": DEFAULT_ARCHIVE_MAX_AGE_DAYS,
    "backupKeepUpdater": DEFAULT_BACKUP_KEEP_UPDATER,
    "backupKeepOthers": DEFAULT_BACKUP_KEEP_OTHERS,
    "backupMaxAgeDays": DEFAULT_BACKUP_MAX_AGE_DAYS,
    "bridgeStateMaxAgeDays": DEFAULT_BRIDGE_STATE_MAX_AGE_DAYS,
    "evidenceKeepDays": DEFAULT_EVIDENCE_KEEP_DAYS,
    "approvalLogArchiveDays": DEFAULT_APPROVAL_LOG_ARCHIVE_DAYS,
    "approvalWorktreeArchiveDays": DEFAULT_APPROVAL_WORKTREE_ARCHIVE_DAYS,
    "vacuumDatabases": True,
}

TERMINAL_RUN_STATUSES = frozenset({
    "done", "failed", "stopped", "completed", "cancelled", "canceled",
    "archived", "removed", "error", "success",
})
ACTIVE_RUN_STATUSES = frozenset({
    "ready", "running", "paused", "queued", "starting", "working", "active",
})
ACTIVE_COORDINATOR_STATUSES = frozenset({
    "working", "waking", "starting", "running",
})
ACTIVE_DISPATCH_STATUSES = frozenset({
    "queued", "starting", "running", "idle", "waiting", "waiting_input",
    "waiting_approval",
})
INACTIVE_DISPATCH_STATUSES = frozenset({
    "completed", "failed", "stopped", "superseded", "released", "archived",
    "cancelled", "canceled",
})
TERMINAL_TASK_STATUSES = frozenset({
    "done", "failed", "cancelled", "canceled", "removed", "superseded",
})
ACTIVE_MESSAGE_STATUSES = frozenset({"queued", "delivering"})

_POLICY_ALIASES = {
    "keepRuns": ("keepRuns", "keep_runs", "maxRuns", "max_runs"),
    "keepTasks": ("keepTasks", "keep_tasks", "maxTasks", "max_tasks"),
    "keepDispatches": (
        "keepDispatches", "keep_dispatches", "maxDispatches",
        "max_dispatches"),
    "keepMessages": (
        "keepMessages", "keep_messages", "maxMessages", "max_messages"),
    "keepQueue": ("keepQueue", "keep_queue", "maxQueue", "max_queue"),
    "keepGates": ("keepGates", "keep_gates", "maxGates", "max_gates"),
    "keepHandoffs": (
        "keepHandoffs", "keep_handoffs", "maxHandoffs", "max_handoffs"),
    "logMaxBytes": (
        "logMaxBytes", "log_max_bytes", "maxLogBytes", "max_log_bytes",
        "maxBytes", "max_bytes"),
    "logBackups": (
        "logBackups", "log_backups", "logBackupCount", "log_backup_count",
        "backups"),
    "logPatterns": (
        "logPatterns", "log_patterns", "patterns"),
    "maxLogFiles": (
        "maxLogFiles", "max_log_files", "maxFiles", "max_files"),
    "logKeepFiles": (
        "logKeepFiles", "log_keep_files", "logArchiveKeep",
        "log_archive_keep", "logArchiveKeepFiles", "log_archive_keep_files"),
    "logArchiveDays": (
        "logArchiveDays", "log_archive_days", "logMaxAgeDays",
        "log_max_age_days"),
    "archiveKeepCount": ("archiveKeepCount", "archive_keep_count"),
    "archiveMaxAgeDays": ("archiveMaxAgeDays", "archive_max_age_days"),
    "backupKeepUpdater": ("backupKeepUpdater", "backup_keep_updater"),
    "backupKeepOthers": ("backupKeepOthers", "backup_keep_others"),
    "backupMaxAgeDays": ("backupMaxAgeDays", "backup_max_age_days"),
    "bridgeStateMaxAgeDays": (
        "bridgeStateMaxAgeDays", "bridge_state_max_age_days"),
    "evidenceKeepDays": ("evidenceKeepDays", "evidence_keep_days"),
    "approvalLogArchiveDays": (
        "approvalLogArchiveDays", "approval_log_archive_days"),
    "approvalWorktreeArchiveDays": (
        "approvalWorktreeArchiveDays", "approval_worktree_archive_days"),
    "vacuumDatabases": ("vacuumDatabases", "vacuum_databases"),
}

_TOP_LEVEL_KINDS = (
    "runs", "tasks", "dispatches", "messages", "gates", "handoffs",
)
_ENTITY_KINDS = (
    "task", "dispatch", "message", "gate", "handoff", "queue",
)


class RetentionError(RuntimeError):
    """Readable operational error raised by retention primitives."""

    def __init__(self, message: str, code: str = "retention_error",
                 details: Optional[Mapping[str, Any]] = None):
        super().__init__(message)
        self.code = code
        self.details = dict(details or {})


class CorruptOrchestrationError(RetentionError):
    """The live orchestration file is not safe to rewrite."""

    def __init__(self, message: str, line: Optional[int] = None,
                 column: Optional[int] = None):
        super().__init__(
            message,
            code="corrupt_orchestration",
            details={"line": line, "column": column},
        )
        self.line = line
        self.column = column


@dataclass
class _Entry:
    kind: str
    key: Any
    value: Any
    run_id: str
    row_id: str
    order: int


def _text_id(value: Any) -> str:
    if isinstance(value, bool):
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, int):
        return str(value)
    return ""


def _row_id(row: Any) -> str:
    return _text_id(row.get("id")) if isinstance(row, dict) else ""


def _run_id(row: Any) -> str:
    return _text_id(row.get("runId")) if isinstance(row, dict) else ""


def _lower_text(value: Any) -> str:
    return value.strip().lower() if isinstance(value, str) else ""


def _as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []


def _as_ref_values(value: Any) -> List[Any]:
    if isinstance(value, list):
        return value
    if isinstance(value, (str, int)) and not isinstance(value, bool):
        return [value]
    return []


def _coerce_limit(value: Any, name: str,
                  allow_none: bool = False) -> Optional[int]:
    if allow_none and value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise RetentionError(
            "%s must be a non-negative integer" % name,
            code="invalid_policy",
        )
    if value < 0:
        raise RetentionError(
            "%s must be a non-negative integer" % name,
            code="invalid_policy",
        )
    return value


def _normalize_patterns(value: Any) -> Tuple[str, ...]:
    if isinstance(value, str):
        patterns = (value,)
    elif isinstance(value, (list, tuple)):
        patterns = tuple(value)
    else:
        raise RetentionError(
            "logPatterns must be a string or a non-empty sequence of strings",
            code="invalid_policy",
        )
    if not patterns or any(
            not isinstance(item, str) or not item.strip()
            for item in patterns):
        raise RetentionError(
            "logPatterns must contain non-empty string patterns",
            code="invalid_policy",
        )
    return tuple(item.strip() for item in patterns)


def _normalize_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        raw = value.strip().lower()
        if raw in ("1", "true", "yes", "on"):
            return True
        if raw in ("0", "false", "no", "off", ""):
            return False
        return bool(raw)
    return bool(value)


def _normalize_bounded_limit(
        value: Any, name: str, minimum: int, maximum: int) -> int:
    limit = _coerce_limit(value, name)
    assert limit is not None
    if limit < minimum:
        raise RetentionError(
            "%s must be at least %d" % (name, minimum),
            code="invalid_policy",
        )
    return min(int(limit), int(maximum))


def _normalize_policy(policy: Optional[Mapping[str, Any]]) -> Dict[str, Any]:
    if policy is None:
        supplied: Mapping[str, Any] = {}
    elif isinstance(policy, Mapping):
        supplied = policy
    else:
        raise RetentionError(
            "policy must be a mapping", code="invalid_policy")

    normalized: Dict[str, Any] = dict(DEFAULT_POLICY)
    normalized["keepGates"] = None
    normalized["keepHandoffs"] = None
    for canonical, aliases in _POLICY_ALIASES.items():
        for alias in aliases:
            if alias in supplied:
                normalized[canonical] = supplied[alias]
                break

    for key in (
            "keepRuns", "keepTasks", "keepDispatches", "keepMessages",
            "keepQueue", "logMaxBytes", "logBackups", "maxLogFiles",
            "logKeepFiles", "logArchiveDays"):
        normalized[key] = _coerce_limit(normalized[key], key)
    for key in ("keepGates", "keepHandoffs"):
        normalized[key] = _coerce_limit(
            normalized[key], key, allow_none=True)

    normalized["logPatterns"] = _normalize_patterns(
        normalized["logPatterns"])
    if normalized["maxLogFiles"] < 1:
        raise RetentionError(
            "maxLogFiles must be at least 1", code="invalid_policy")
    normalized["maxLogFiles"] = min(
        int(normalized["maxLogFiles"]), MAX_LOG_FILES)
    normalized["archiveKeepCount"] = _normalize_bounded_limit(
        normalized["archiveKeepCount"], "archiveKeepCount",
        1, MAX_ARCHIVE_KEEP_COUNT)
    normalized["archiveMaxAgeDays"] = _normalize_bounded_limit(
        normalized["archiveMaxAgeDays"], "archiveMaxAgeDays",
        1, MAX_ARCHIVE_MAX_AGE_DAYS)
    normalized["backupKeepUpdater"] = _normalize_bounded_limit(
        normalized["backupKeepUpdater"], "backupKeepUpdater",
        1, MAX_BACKUP_KEEP_UPDATER)
    normalized["backupKeepOthers"] = _normalize_bounded_limit(
        normalized["backupKeepOthers"], "backupKeepOthers",
        0, MAX_BACKUP_KEEP_OTHERS)
    normalized["backupMaxAgeDays"] = _normalize_bounded_limit(
        normalized["backupMaxAgeDays"], "backupMaxAgeDays",
        1, MAX_BACKUP_MAX_AGE_DAYS)
    normalized["bridgeStateMaxAgeDays"] = _normalize_bounded_limit(
        normalized["bridgeStateMaxAgeDays"], "bridgeStateMaxAgeDays",
        1, MAX_BRIDGE_STATE_MAX_AGE_DAYS)
    normalized["evidenceKeepDays"] = _normalize_bounded_limit(
        normalized["evidenceKeepDays"], "evidenceKeepDays",
        1, MAX_EVIDENCE_KEEP_DAYS)
    normalized["approvalLogArchiveDays"] = _normalize_bounded_limit(
        normalized["approvalLogArchiveDays"], "approvalLogArchiveDays",
        0, MAX_APPROVAL_ARCHIVE_DAYS)
    normalized["approvalWorktreeArchiveDays"] = _normalize_bounded_limit(
        normalized["approvalWorktreeArchiveDays"],
        "approvalWorktreeArchiveDays", 0, MAX_APPROVAL_ARCHIVE_DAYS)
    normalized["vacuumDatabases"] = _normalize_bool(
        normalized["vacuumDatabases"])
    return normalized


def _policy_json(policy: Mapping[str, Any]) -> Dict[str, Any]:
    out = dict(policy)
    out["logPatterns"] = list(policy.get("logPatterns") or ())
    return out


def _coerce_now(now: Any) -> datetime.datetime:
    if now is None:
        return datetime.datetime.now(datetime.timezone.utc).replace(
            microsecond=0)
    if isinstance(now, bool):
        raise RetentionError(
            "now must be an ISO timestamp or Unix epoch",
            code="invalid_time",
        )
    if isinstance(now, (int, float)):
        try:
            return datetime.datetime.fromtimestamp(
                float(now), datetime.timezone.utc).replace(microsecond=0)
        except (OSError, OverflowError, ValueError):
            raise RetentionError(
                "now is outside the supported timestamp range",
                code="invalid_time",
            )
    if isinstance(now, datetime.datetime):
        value = now
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.timezone.utc)
        return value.astimezone(datetime.timezone.utc).replace(microsecond=0)
    if isinstance(now, str):
        raw = now.strip()
        if not raw:
            raise RetentionError(
                "now must not be empty", code="invalid_time")
        try:
            if raw.replace(".", "", 1).isdigit():
                return datetime.datetime.fromtimestamp(
                    float(raw), datetime.timezone.utc).replace(microsecond=0)
            parsed = datetime.datetime.fromisoformat(
                raw[:-1] + "+00:00" if raw.endswith("Z") else raw)
        except (OSError, OverflowError, ValueError):
            raise RetentionError(
                "now must be an ISO timestamp or Unix epoch",
                code="invalid_time",
            )
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        return parsed.astimezone(datetime.timezone.utc).replace(microsecond=0)
    raise RetentionError(
        "now must be an ISO timestamp or Unix epoch",
        code="invalid_time",
    )


def _timestamp_epoch(value: Any) -> Optional[float]:
    if value is None or value == "" or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        try:
            return float(value)
        except (OverflowError, ValueError):
            return None
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        if raw.replace(".", "", 1).isdigit():
            return float(raw)
        parsed = datetime.datetime.fromisoformat(
            raw[:-1] + "+00:00" if raw.endswith("Z") else raw)
    except (OSError, OverflowError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.astimezone(datetime.timezone.utc).timestamp()


def _entry_recency_key(entry: _Entry) -> Tuple[int, float, int]:
    row = entry.value
    epoch: Optional[float] = None
    if isinstance(row, dict):
        for field in ("createdAt", "updatedAt"):
            epoch = _timestamp_epoch(row.get(field))
            if epoch is not None:
                break
    if epoch is None:
        return (0, 0.0, entry.order)
    return (1, epoch, entry.order)


def _raw_parent_id(row: Mapping[str, Any], keys: Iterable[str]) -> str:
    for key in keys:
        raw = row.get(key)
        if isinstance(raw, dict):
            raw = raw.get("id") or raw.get("taskId")
        value = _text_id(raw)
        if value:
            return value
    return ""


def _iter_row_refs(
        kind: str, row: Any,
        include_optional_thread: bool = True
) -> List[Tuple[str, str, bool]]:
    """Return (target_kind, target_id, required) references for one row."""
    if not isinstance(row, dict):
        return []
    refs: List[Tuple[str, str, bool]] = []
    seen: Set[Tuple[str, str, bool]] = set()

    def add(target_kind: str, raw: Any, required: bool = True) -> None:
        ref_id = _text_id(raw)
        if not ref_id:
            return
        item = (target_kind, ref_id, required)
        if item not in seen:
            seen.add(item)
            refs.append(item)

    if kind == "task":
        for dep in _as_ref_values(row.get("deps")):
            add("task", dep)
        parent_id = _raw_parent_id(
            row, ("parentTaskId", "parentId", "parent"))
        add("task", parent_id)
        for key in ("followupOfTaskId",):
            add("task", row.get(key))
        add("dispatch", row.get("winnerDispatchId"))
        add("dispatch", row.get("parentDispatchId"))
        add("dispatch", row.get("continuationOfDispatchId"))
        for dispatch_id in _as_ref_values(row.get("dispatchIds")):
            add("dispatch", dispatch_id)
        add("message", row.get("sourceMessageId"))
        add("handoff", row.get("handoffId"))
    elif kind == "dispatch":
        add("task", row.get("taskId"))
        for key in (
                "parentDispatchId", "retryOf", "continuedFromDispatchId",
                "reuseFromDispatchId", "stoppedByDispatchId"):
            add("dispatch", row.get(key))
        add("handoff", row.get("handoffId"))
        add("message", row.get("deliveryMessageId"))
    elif kind in ("message", "queue"):
        add("task", row.get("taskId"))
        add("dispatch", row.get("dispatchId"))
        if kind == "queue":
            target = _text_id(row.get("target"))
            if target and target != "coordinator":
                add("dispatch", target)
            add("task", row.get("deliveryTaskId"))
            add("dispatch", row.get("deliveredToDispatchId"))
            add("dispatch", row.get("deliveryDispatchId"))
        if include_optional_thread:
            thread_id = _text_id(
                row.get("threadId") or row.get("thread_id"))
            if thread_id and thread_id != _row_id(row):
                add("message", thread_id, required=False)
        add("message", row.get("parentMessageId"))
    elif kind == "gate":
        add("task", row.get("taskId"))
        add("dispatch", row.get("dispatchId"))
        add("dispatch", row.get("parentDispatchId"))
    elif kind == "handoff":
        task_id = _text_id(row.get("taskId"))
        if task_id and task_id != "coordinator-thread":
            add("task", task_id)
        add("dispatch", row.get("sourceDispatchId"))
        add("dispatch", row.get("dispatchId"))
    return refs


def _iter_run_refs(run: Any) -> List[Tuple[str, str, bool]]:
    if not isinstance(run, dict):
        return []
    refs: List[Tuple[str, str, bool]] = []
    seen: Set[Tuple[str, str, bool]] = set()

    def add(raw: Any) -> None:
        ref_id = _text_id(raw)
        if not ref_id:
            return
        item = ("message", ref_id, True)
        if item not in seen:
            seen.add(item)
            refs.append(item)

    for event in _as_list(run.get("coordinatorEvents")):
        if isinstance(event, dict):
            add(event.get("messageId"))
    add(run.get("coordinatorSessionMessageId"))
    return refs


class _StateIndex:
    def __init__(self, data: Mapping[str, Any]):
        self.data = data
        self.entries: Dict[str, List[_Entry]] = {
            "run": [],
            "task": [],
            "dispatch": [],
            "message": [],
            "gate": [],
            "handoff": [],
            "queue": [],
        }
        self.by_kind_id: Dict[str, Dict[str, List[_Entry]]] = {
            kind: {} for kind in self.entries
        }
        self.run_id_counts: Dict[str, int] = {}
        self.run_entries_by_id: Dict[str, List[_Entry]] = {}

        runs = _as_list(data.get("runs"))
        for index, row in enumerate(runs):
            run_id = _row_id(row)
            entry = _Entry("run", index, row, run_id, run_id, index)
            self._add(entry)
            if run_id:
                self.run_entries_by_id.setdefault(run_id, []).append(entry)
                self.run_id_counts[run_id] = (
                    self.run_id_counts.get(run_id, 0) + 1)

        mapping = (
            ("task", "tasks"),
            ("dispatch", "dispatches"),
            ("message", "messages"),
            ("gate", "gates"),
            ("handoff", "handoffs"),
        )
        for kind, collection in mapping:
            for index, row in enumerate(_as_list(data.get(collection))):
                entry = _Entry(
                    kind=kind,
                    key=index,
                    value=row,
                    run_id=_run_id(row),
                    row_id=_row_id(row),
                    order=index,
                )
                self._add(entry)

        queue_order = 0
        for run_index, run in enumerate(runs):
            if not isinstance(run, dict):
                continue
            queue_rows = run.get("messageQueue")
            if not isinstance(queue_rows, list):
                continue
            owner_run_id = _row_id(run)
            for queue_index, row in enumerate(queue_rows):
                entry = _Entry(
                    kind="queue",
                    key=(run_index, queue_index),
                    value=row,
                    run_id=owner_run_id,
                    row_id=_row_id(row),
                    order=queue_order,
                )
                queue_order += 1
                self._add(entry)

    def _add(self, entry: _Entry) -> None:
        self.entries[entry.kind].append(entry)
        if entry.row_id:
            self.by_kind_id[entry.kind].setdefault(
                entry.row_id, []).append(entry)

    def is_ambiguous(self, kind: str, row_id: str) -> bool:
        if not row_id:
            return False
        if kind in ("message", "queue"):
            return (
                len(self.by_kind_id["message"].get(row_id, ())) +
                len(self.by_kind_id["queue"].get(row_id, ()))
            ) > 1
        return len(self.by_kind_id[kind].get(row_id, ())) > 1

    def resolve(self, target_kind: str,
                ref_id: str) -> List[_Entry]:
        if not ref_id:
            return []
        if target_kind == "message":
            return (
                list(self.by_kind_id["message"].get(ref_id, ())) +
                list(self.by_kind_id["queue"].get(ref_id, ()))
            )
        return list(self.by_kind_id.get(target_kind, {}).get(ref_id, ()))

    def rows_for_run(self, run_id: str, kinds: Iterable[str]) -> List[_Entry]:
        wanted = set(kinds)
        out: List[_Entry] = []
        for entries in self.entries.values():
            for entry in entries:
                if entry.kind in wanted and entry.run_id == run_id:
                    out.append(entry)
        return out


def _dispatch_is_live(row: Any) -> bool:
    if not isinstance(row, dict):
        return False
    if (row.get("removed") or row.get("released") or
            row.get("releasedAt") or row.get("fenced") or
            row.get("abandoned")):
        return False
    status = _lower_text(row.get("status"))
    if not status:
        return True
    return status not in INACTIVE_DISPATCH_STATUSES


def _run_activity_reason(index: _StateIndex, run_entry: _Entry) -> str:
    """Return a reason when a run cannot be archived, else an empty string."""
    run = run_entry.value
    if not isinstance(run, dict) or not run_entry.row_id:
        return "invalid_run"
    if _lower_text(run.get("coordinatorStatus")) in \
            ACTIVE_COORDINATOR_STATUSES:
        return "coordinator_working"
    if run.get("coordinatorSessionActive") is True:
        return "coordinator_session_active"

    run_id = run_entry.row_id
    for entry in index.rows_for_run(run_id, ("dispatch",)):
        if _dispatch_is_live(entry.value):
            return "active_dispatch"
    for entry in index.rows_for_run(run_id, ("gate",)):
        if isinstance(entry.value, dict) and (
                _lower_text(entry.value.get("status")) == "open"):
            return "open_gate"
    for entry in index.rows_for_run(run_id, ("queue",)):
        if not isinstance(entry.value, dict):
            continue
        status = _lower_text(entry.value.get("status"))
        if not status or status in ACTIVE_MESSAGE_STATUSES:
            return "active_queue"

    status = _lower_text(run.get("status"))
    explicit_archived = bool(
        run.get("removed") or run.get("archived") or run.get("removedAt"))
    if status in ACTIVE_RUN_STATUSES:
        return "active_run"
    if status in TERMINAL_RUN_STATUSES or explicit_archived:
        # Stale wake events on a finished/removed run move with the run.
        return ""
    return "unknown_run_status"


def _lexists(path: Path) -> bool:
    return os.path.lexists(str(path))


def _fsync_directory(path: Path) -> None:
    try:
        fd = os.open(str(path), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _atomic_replace(source: str, destination: str) -> None:
    os.replace(source, destination)


def _atomic_write_bytes(path: Path, payload: bytes) -> None:
    path = Path(path)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent),
        prefix="." + path.name + ".",
        suffix=".tmp",
    )
    fd_open = True
    tmp_path: Optional[Path] = Path(tmp_name)
    try:
        os.fchmod(fd, 0o600)
        handle = os.fdopen(fd, "wb")
        fd_open = False
        with handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        _atomic_replace(str(tmp_path), str(path))
        tmp_path = None
        try:
            os.chmod(str(path), 0o600)
        except OSError:
            pass
        _fsync_directory(path.parent)
    except Exception:
        if fd_open:
            try:
                os.close(fd)
            except OSError:
                pass
        if tmp_path is not None and _lexists(tmp_path):
            try:
                os.unlink(str(tmp_path))
            except OSError:
                pass
        raise


def _ensure_private_dir(path: Path, create: bool = True) -> bool:
    """Ensure a 0700 non-symlink directory; return True when it exists."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        if not create:
            return False
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
        info = path.lstat()
    if stat.S_ISLNK(info.st_mode):
        raise RetentionError(
            "archive directory must not be a symbolic link",
            code="symlink_not_allowed",
        )
    if not stat.S_ISDIR(info.st_mode):
        raise RetentionError(
            "archive path must be a directory",
            code="archive_not_directory",
        )
    if create:
        try:
            os.chmod(str(path), 0o700)
        except OSError as exc:
            raise RetentionError(
                "unable to secure archive directory (%s)" % (
                    exc.strerror or exc.__class__.__name__),
                code="chmod_failed",
            )
    return True


def _read_regular_file_bytes(path: Path, label: str) -> Optional[bytes]:
    flags = (
        os.O_RDONLY |
        getattr(os, "O_NOFOLLOW", 0) |
        getattr(os, "O_NONBLOCK", 0)
    )
    try:
        fd = os.open(str(path), flags)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise RetentionError(
                "%s must not be a symbolic link" % label,
                code="symlink_not_allowed",
            )
        raise RetentionError(
            "unable to read %s (%s)" % (
                label, exc.strerror or exc.__class__.__name__),
            code="read_failed",
        )
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise RetentionError(
                "%s must be a regular file" % label,
                code="not_regular_file",
            )
        with os.fdopen(fd, "rb") as handle:
            fd = -1
            try:
                return handle.read()
            except OSError as exc:
                raise RetentionError(
                    "unable to read %s (%s)" % (
                        label, exc.strerror or exc.__class__.__name__),
                    code="read_failed",
                )
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass


def _validate_state_shape(data: Any) -> None:
    if not isinstance(data, dict):
        raise CorruptOrchestrationError(
            "orchestration.json root must be a JSON object")
    for key in _TOP_LEVEL_KINDS:
        if key in data and not isinstance(data[key], list):
            raise CorruptOrchestrationError(
                "orchestration.json field %r must be an array" % key)
    if ("coordinatorBindings" in data and
            not isinstance(data["coordinatorBindings"], dict)):
        raise CorruptOrchestrationError(
            "orchestration.json field 'coordinatorBindings' must be an object")


def _load_orchestration_state(
        path: Path) -> Tuple[Optional[Dict[str, Any]], bytes]:
    raw = _read_regular_file_bytes(path, "orchestration.json")
    if raw is None:
        return None, b""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise CorruptOrchestrationError(
            "orchestration.json is not valid UTF-8")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise CorruptOrchestrationError(
            "orchestration.json is not valid JSON at line %d, column %d" % (
                exc.lineno, exc.colno),
            line=exc.lineno,
            column=exc.colno,
        )
    _validate_state_shape(data)
    return data, raw


def _json_bytes(value: Any) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, indent=2).encode("utf-8")


def _state_bytes(value: Any, original_size: int) -> bytes:
    """Prefer pretty JSON, falling back to compact when it guarantees shrink."""
    pretty = _json_bytes(value)
    if len(pretty) < original_size:
        return pretty
    compact = json.dumps(
        value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return compact if len(compact) < len(pretty) else pretty


def _archive_stamp(moment: datetime.datetime) -> str:
    return moment.strftime("%Y%m%dT%H%M%SZ")


def _iso_utc(moment: datetime.datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _next_archive_path(
        archive_dir: Path, moment: datetime.datetime) -> Path:
    stamp = _archive_stamp(moment)
    candidate = archive_dir / ("orchestration-%s.json" % stamp)
    suffix = 1
    while _lexists(candidate):
        candidate = archive_dir / (
            "orchestration-%s-%d.json" % (stamp, suffix))
        suffix += 1
    return candidate


class _SkipTracker:
    def __init__(self) -> None:
        self.items: Dict[Tuple[str, Any], Tuple[str, str]] = {}

    def mark(self, kind: str, key: Any, reason: str,
             replace: bool = False) -> None:
        token = (kind, key)
        if token in self.items and not replace:
            return
        self.items[token] = (kind, reason or "conservative")

    def counts(self) -> Tuple[int, Dict[str, int], Dict[str, int]]:
        by_kind: Dict[str, int] = {}
        by_reason: Dict[str, int] = {}
        for kind, reason in self.items.values():
            by_kind[kind] = by_kind.get(kind, 0) + 1
            by_reason[reason] = by_reason.get(reason, 0) + 1
        return len(self.items), by_kind, by_reason


def _plan_run_archival(
        index: _StateIndex,
        data: Mapping[str, Any],
        policy: Mapping[str, Any],
        skips: _SkipTracker,
) -> Set[str]:
    """Choose old terminal run ids that can be moved without breaking refs."""
    runs = sorted(index.entries["run"], key=_entry_recency_key)
    keep_runs = int(policy["keepRuns"])
    recent_entries = runs[-keep_runs:] if keep_runs else []
    recent_ids = {
        entry.row_id for entry in recent_entries if entry.row_id
    }
    known_run_ids = set(index.run_entries_by_id)
    archive_ids: Set[str] = set()

    for entry in runs:
        run_id = entry.row_id
        if not isinstance(entry.value, dict) or not run_id:
            skips.mark("run", entry.key, "invalid_run")
            continue
        if run_id in recent_ids:
            continue
        if index.run_id_counts.get(run_id, 0) > 1:
            skips.mark("run", entry.key, "ambiguous_id")
            continue
        reason = _run_activity_reason(index, entry)
        if reason:
            skips.mark("run", entry.key, reason)
            continue
        archive_ids.add(run_id)

    for key in ("activeRun", "active_run"):
        raw = data.get(key)
        active_id = _text_id(
            raw.get("id") if isinstance(raw, dict) else raw)
        if active_id and active_id in archive_ids:
            archive_ids.discard(active_id)
            for entry in index.run_entries_by_id.get(active_id, ()):
                skips.mark(
                    "run", entry.key, "active_run_reference")

    for run_id in list(archive_ids):
        ambiguous = False
        for entry in index.rows_for_run(run_id, _ENTITY_KINDS):
            if entry.row_id and index.is_ambiguous(
                    entry.kind, entry.row_id):
                ambiguous = True
                break
        if ambiguous:
            archive_ids.discard(run_id)
            for entry in index.run_entries_by_id.get(run_id, ()):
                skips.mark("run", entry.key, "ambiguous_id")

    while True:
        changed = False
        selected_entities = [
            entry
            for kind in _ENTITY_KINDS
            for entry in index.entries[kind]
            if not entry.run_id or entry.run_id not in archive_ids
        ]
        for entry in selected_entities:
            for target_kind, ref_id, _required in _iter_row_refs(
                    entry.kind, entry.value, include_optional_thread=True):
                for target in index.resolve(target_kind, ref_id):
                    if target.run_id and target.run_id in archive_ids:
                        archive_ids.discard(target.run_id)
                        for run_entry in index.run_entries_by_id.get(
                                target.run_id, ()):
                            skips.mark(
                                "run", run_entry.key,
                                "reference_integrity")
                        changed = True
        for run_entry in index.entries["run"]:
            run_id = run_entry.row_id
            if not run_id or run_id in archive_ids:
                continue
            for target_kind, ref_id, _required in _iter_run_refs(
                    run_entry.value):
                for target in index.resolve(target_kind, ref_id):
                    if target.run_id and target.run_id in archive_ids:
                        archive_ids.discard(target.run_id)
                        for kept_entry in index.run_entries_by_id.get(
                                target.run_id, ()):
                            skips.mark(
                                "run", kept_entry.key,
                                "reference_integrity")
                        changed = True
        if not changed:
            break

    # Unknown run ids cannot be mapped to an archive owner; keep them.
    archive_ids.difference_update(archive_ids - known_run_ids)
    return archive_ids


def _pool_resolve(
        pool_by_id: Mapping[str, Mapping[str, List[_Entry]]],
        target_kind: str,
        ref_id: str,
) -> List[_Entry]:
    if not ref_id:
        return []
    if target_kind == "message":
        return (
            list(pool_by_id["message"].get(ref_id, ())) +
            list(pool_by_id["queue"].get(ref_id, ()))
        )
    return list(pool_by_id.get(target_kind, {}).get(ref_id, ()))


def _select_newest(
        entries: Sequence[_Entry], limit: Optional[int]) -> Set[Any]:
    if limit is None:
        return {entry.key for entry in entries}
    if limit <= 0:
        return set()
    ordered = sorted(entries, key=_entry_recency_key)
    return {entry.key for entry in ordered[-limit:]}


def _forced_reason(
        kind: str,
        entry: _Entry,
        index: _StateIndex,
        open_gate_task_ids: Set[str],
        active_dispatch_task_ids: Set[str],
        event_message_ids: Set[str],
) -> str:
    row = entry.value
    if not isinstance(row, dict):
        return "invalid_row"
    if not entry.row_id:
        return "invalid_row"
    if index.is_ambiguous(kind, entry.row_id):
        return "ambiguous_id"
    if kind == "task":
        if (row.get("gateOpen") is True or
                entry.row_id in open_gate_task_ids):
            return "open_gate"
        if entry.row_id in active_dispatch_task_ids:
            return "active_dispatch"
        status = _lower_text(row.get("status"))
        if status not in TERMINAL_TASK_STATUSES:
            return "active_task"
    elif kind == "dispatch":
        if _dispatch_is_live(row):
            return "active_dispatch"
    elif kind == "queue":
        status = _lower_text(row.get("status"))
        if not status or status in ACTIVE_MESSAGE_STATUSES:
            return "active_queue"
        if entry.row_id in event_message_ids:
            return "coordinator_event"
        if row.get("keepOpen") is True:
            return "keep_open"
    elif kind == "gate":
        if _lower_text(row.get("status")) != "resolved":
            return "open_gate"
    return ""


def _plan_entity_retention(
        index: _StateIndex,
        archive_run_ids: Set[str],
        policy: Mapping[str, Any],
        skips: _SkipTracker,
) -> Dict[str, Set[Any]]:
    pool: Dict[str, List[_Entry]] = {}
    pool_by_key: Dict[str, Dict[Any, _Entry]] = {}
    pool_by_id: Dict[str, Dict[str, List[_Entry]]] = {}
    for kind in _ENTITY_KINDS:
        pool[kind] = [
            entry for entry in index.entries[kind]
            if not entry.run_id or entry.run_id not in archive_run_ids
        ]
        pool_by_key[kind] = {entry.key: entry for entry in pool[kind]}
        by_id: Dict[str, List[_Entry]] = {}
        for entry in pool[kind]:
            if entry.row_id:
                by_id.setdefault(entry.row_id, []).append(entry)
        pool_by_id[kind] = by_id

    known_run_ids = set(index.run_entries_by_id)
    open_gate_task_ids: Set[str] = set()
    active_dispatch_task_ids: Set[str] = set()
    event_message_ids: Set[str] = set()
    for entry in pool["gate"]:
        row = entry.value
        if isinstance(row, dict) and _lower_text(
                row.get("status")) == "open":
            task_id = _text_id(row.get("taskId"))
            if task_id:
                open_gate_task_ids.add(task_id)
    for entry in pool["dispatch"]:
        if _dispatch_is_live(entry.value):
            task_id = _text_id(
                entry.value.get("taskId")
                if isinstance(entry.value, dict) else "")
            if task_id:
                active_dispatch_task_ids.add(task_id)
    for run_entry in index.entries["run"]:
        if run_entry.row_id and run_entry.row_id in archive_run_ids:
            continue
        for _target_kind, ref_id, _required in _iter_run_refs(
                run_entry.value):
            event_message_ids.add(ref_id)

    limit_fields = {
        "task": "keepTasks",
        "dispatch": "keepDispatches",
        "message": "keepMessages",
        "queue": "keepQueue",
        "gate": "keepGates",
        "handoff": "keepHandoffs",
    }
    policy_selected: Dict[str, Set[Any]] = {}
    for kind in _ENTITY_KINDS:
        limit = policy.get(limit_fields[kind])
        if kind in ("gate", "handoff") and limit is None:
            # Resolved gates and handoffs follow their kept task/dispatch
            # instead of pinning every old task beyond the task cap.
            policy_selected[kind] = set()
        else:
            policy_selected[kind] = _select_newest(
                pool[kind], limit if isinstance(limit, int) else None)

    kept: Dict[str, Set[Any]] = {
        kind: set(policy_selected[kind]) for kind in _ENTITY_KINDS
    }
    added_reason: Dict[Tuple[str, Any], str] = {}

    def add_entry(entry: _Entry, reason: str) -> bool:
        if entry.key in kept[entry.kind]:
            return False
        kept[entry.kind].add(entry.key)
        added_reason[(entry.kind, entry.key)] = reason
        return True

    for kind in _ENTITY_KINDS:
        for entry in pool[kind]:
            reason = _forced_reason(
                kind, entry, index, open_gate_task_ids,
                active_dispatch_task_ids, event_message_ids)
            if reason:
                add_entry(entry, reason)

    pending: Any = deque()
    queued_tokens: Set[Tuple[str, Any]] = set()

    def enqueue(token: Tuple[str, Any]) -> None:
        if token not in queued_tokens:
            queued_tokens.add(token)
            pending.append(token)

    for kind in _ENTITY_KINDS:
        for key in kept[kind]:
            enqueue((kind, key))
    for run_entry in index.entries["run"]:
        if not run_entry.row_id or run_entry.row_id not in archive_run_ids:
            enqueue(("run", run_entry.key))

    unresolved: Set[Tuple[str, Any]] = set()
    processed: Set[Tuple[str, Any]] = set()

    def target_is_kept(target_kind: str, ref_id: str) -> bool:
        return any(
            target.key in kept[target.kind]
            for target in _pool_resolve(pool_by_id, target_kind, ref_id)
        )

    while True:
        while pending:
            token = pending.popleft()
            if token in processed:
                continue
            processed.add(token)
            kind, key = token
            if kind == "run":
                run_entry = next(
                    (entry for entry in index.entries["run"]
                     if entry.key == key), None)
                if run_entry is None:
                    continue
                refs = _iter_run_refs(run_entry.value)
            else:
                entry = pool_by_key[kind].get(key)
                if entry is None:
                    continue
                refs = _iter_row_refs(kind, entry.value)

            for target_kind, ref_id, required in refs:
                targets = _pool_resolve(pool_by_id, target_kind, ref_id)
                if not targets:
                    if required and not index.resolve(target_kind, ref_id):
                        unresolved.add(token)
                    continue
                reason = (
                    "thread_integrity"
                    if not required and target_kind == "message"
                    else "reference_integrity"
                )
                for target in targets:
                    if add_entry(target, reason):
                        enqueue((target.kind, target.key))

        attached = False
        if policy.get("keepGates") is None:
            for entry in pool["gate"]:
                if entry.key in kept["gate"] or not isinstance(
                        entry.value, dict):
                    continue
                row = entry.value
                refs = (
                    ("task", _text_id(row.get("taskId"))),
                    ("dispatch", _text_id(row.get("dispatchId"))),
                    ("dispatch", _text_id(row.get("parentDispatchId"))),
                )
                linked = any(
                    ref_id and target_is_kept(kind, ref_id)
                    for kind, ref_id in refs
                )
                missing = any(
                    ref_id and not index.resolve(kind, ref_id)
                    for kind, ref_id in refs
                )
                if linked or missing:
                    add_entry(
                        entry,
                        "attached_to_kept_item" if linked
                        else "unresolved_reference")
                    enqueue(("gate", entry.key))
                    if missing:
                        unresolved.add(("gate", entry.key))
                    attached = True

        if policy.get("keepHandoffs") is None:
            for entry in pool["handoff"]:
                if entry.key in kept["handoff"] or not isinstance(
                        entry.value, dict):
                    continue
                row = entry.value
                task_id = _text_id(row.get("taskId"))
                dispatch_id = _text_id(row.get("sourceDispatchId"))
                linked = (
                    task_id == "coordinator-thread" or
                    (task_id and target_is_kept("task", task_id)) or
                    (dispatch_id and target_is_kept(
                        "dispatch", dispatch_id))
                )
                missing = (
                    (task_id and task_id != "coordinator-thread" and
                     not index.resolve("task", task_id)) or
                    (dispatch_id and not index.resolve(
                        "dispatch", dispatch_id))
                )
                if linked or missing:
                    add_entry(
                        entry,
                        "attached_to_kept_item" if linked
                        else "unresolved_reference")
                    enqueue(("handoff", entry.key))
                    if missing:
                        unresolved.add(("handoff", entry.key))
                    attached = True
        if not attached:
            break

    for kind in _ENTITY_KINDS:
        if policy.get(limit_fields[kind]) is not None:
            extra = kept[kind] - policy_selected[kind]
            for key in extra:
                skips.mark(
                    kind, key,
                    added_reason.get(
                        (kind, key), "reference_integrity"))
        for entry in pool[kind]:
            if (not entry.run_id or entry.run_id not in known_run_ids):
                skips.mark(
                    kind, entry.key, "orphaned_run_reference")

    for kind, key in unresolved:
        skips.mark(kind, key, "unresolved_reference")

    return kept


_COLLECTION_BY_KIND = {
    "task": "tasks",
    "dispatch": "dispatches",
    "message": "messages",
    "gate": "gates",
    "handoff": "handoffs",
}


def _build_state_payloads(
        index: _StateIndex,
        data: Mapping[str, Any],
        policy: Mapping[str, Any],
        archive_run_ids: Set[str],
        kept: Mapping[str, Set[Any]],
        moment: datetime.datetime,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, int]]:
    final_runs: List[Any] = []
    archived_runs: List[Any] = []
    for run_entry in index.entries["run"]:
        if run_entry.row_id and run_entry.row_id in archive_run_ids:
            archived_runs.append(run_entry.value)
            continue
        row = run_entry.value
        if isinstance(row, dict) and isinstance(
                row.get("messageQueue"), list):
            original_queue = row["messageQueue"]
            kept_queue = [
                queue_row
                for queue_index, queue_row in enumerate(original_queue)
                if (run_entry.key, queue_index) in kept["queue"]
            ]
            if len(kept_queue) != len(original_queue):
                row = dict(row)
                row["messageQueue"] = kept_queue
        final_runs.append(row)

    final_entities: Dict[str, List[Any]] = {}
    archived_entities: Dict[str, List[Any]] = {}
    for kind, collection in _COLLECTION_BY_KIND.items():
        final_entities[collection] = [
            entry.value for entry in index.entries[kind]
            if entry.key in kept[kind]
        ]
        archived_entities[collection] = [
            entry.value for entry in index.entries[kind]
            if entry.key not in kept[kind]
        ]

    archived_queue: List[Any] = []
    for entry in index.entries["queue"]:
        if entry.key in kept["queue"]:
            continue
        row = entry.value
        if isinstance(row, dict):
            copy = dict(row)
            if not _text_id(copy.get("runId")) and entry.run_id:
                copy["runId"] = entry.run_id
            archived_queue.append(copy)
        else:
            archived_queue.append(row)

    final_data: Dict[str, Any] = dict(data)
    if "runs" in data:
        final_data["runs"] = final_runs
    for kind, collection in _COLLECTION_BY_KIND.items():
        if collection in data:
            final_data[collection] = final_entities[collection]

    archived_bindings: Dict[str, Any] = {}
    removed_binding_keys: Set[Any] = set()
    bindings = data.get("coordinatorBindings")
    if isinstance(bindings, dict):
        for handle, run_id in bindings.items():
            if _text_id(run_id) in archive_run_ids:
                archived_bindings[handle] = run_id
                removed_binding_keys.add(handle)
        if removed_binding_keys:
            final_data["coordinatorBindings"] = {
                handle: run_id for handle, run_id in bindings.items()
                if handle not in removed_binding_keys
            }

    archive_payload = {
        "archiveVersion": ARCHIVE_VERSION,
        "archivedAt": _iso_utc(moment),
        "policy": _policy_json(policy),
        "sourceVersion": data.get("version", 1),
        "runs": archived_runs,
        "tasks": archived_entities["tasks"],
        "dispatches": archived_entities["dispatches"],
        "messages": archived_entities["messages"],
        "gates": archived_entities["gates"],
        "handoffs": archived_entities["handoffs"],
        # Archived runs keep their nested messageQueue; this flattened index
        # also includes queue rows pruned from runs that remain in the live
        # state.
        "queue": archived_queue,
        "coordinatorBindings": archived_bindings,
        "next": data.get("next"),
    }

    kept_queue_count = sum(
        len(run.get("messageQueue") or [])
        for run in final_runs if isinstance(run, dict)
    )
    counts = {
        "archivedRuns": len(archived_runs),
        "archivedTasks": len(archived_entities["tasks"]),
        "archivedDispatches": len(archived_entities["dispatches"]),
        "archivedMessages": len(archived_entities["messages"]),
        "archivedGates": len(archived_entities["gates"]),
        "archivedHandoffs": len(archived_entities["handoffs"]),
        "archivedQueue": len(archived_queue),
        "archivedBindings": len(archived_bindings),
        "keptRuns": len(final_runs),
        "keptTasks": len(final_entities["tasks"]),
        "keptDispatches": len(final_entities["dispatches"]),
        "keptMessages": len(final_entities["messages"]),
        "keptGates": len(final_entities["gates"]),
        "keptHandoffs": len(final_entities["handoffs"]),
        "keptQueue": kept_queue_count,
    }
    return final_data, archive_payload, counts


def _empty_state_counts() -> Dict[str, int]:
    return {
        "archivedRuns": 0,
        "archivedTasks": 0,
        "archivedDispatches": 0,
        "archivedMessages": 0,
        "archivedGates": 0,
        "archivedHandoffs": 0,
        "archivedQueue": 0,
        "archivedBindings": 0,
        "keptRuns": 0,
        "keptTasks": 0,
        "keptDispatches": 0,
        "keptMessages": 0,
        "keptGates": 0,
        "keptHandoffs": 0,
        "keptQueue": 0,
    }


def _kind_report_key(kind: str) -> str:
    return {
        "run": "runs",
        "task": "tasks",
        "dispatch": "dispatches",
        "message": "messages",
        "gate": "gates",
        "handoff": "handoffs",
        "queue": "queue",
    }.get(kind, kind)


def _state_report(
        *,
        policy: Mapping[str, Any],
        dry_run: bool,
        missing: bool,
        changed: bool,
        bytes_before: int,
        bytes_after: int,
        counts: Mapping[str, int],
        skips: _SkipTracker,
        archive_path: Optional[str] = None,
        planned_archive_path: Optional[str] = None,
) -> Dict[str, Any]:
    skipped, by_kind, by_reason = skips.counts()
    normalized_by_kind = {
        _kind_report_key(kind): by_kind.get(kind, 0)
        for kind in ("run", "task", "dispatch", "message", "gate", "handoff", "queue")
    }
    report = {
        "ok": True,
        "dryRun": bool(dry_run),
        "missing": bool(missing),
        "changed": bool(changed),
        "archivePath": archive_path,
        "plannedArchivePath": planned_archive_path,
        "bytesBefore": int(bytes_before),
        "bytesAfter": int(bytes_after),
        "bytesSaved": max(0, int(bytes_before) - int(bytes_after)),
        "skipped": skipped,
        "skippedByKind": normalized_by_kind,
        "skipReasons": dict(sorted(by_reason.items())),
        "policy": _policy_json(policy),
    }
    report.update(counts)
    return report


def archive_orchestration_state(
        state_dir: Any,
        policy: Optional[Mapping[str, Any]] = None,
        dry_run: bool = False,
        now: Any = None,
) -> Dict[str, Any]:
    """Archive old terminal runs and prune excess rows from retained runs.

    The archive file is written first, atomically and with mode 0600, before
    the live orchestration file is replaced.  ``dry_run`` performs the full
    planning pass without creating directories or writing files.
    """
    normalized = _normalize_policy(policy)
    moment = _coerce_now(now)
    state_path = (
        Path(os.fsdecode(state_dir)).expanduser() / ORCHESTRATION_FILE)
    data, raw = _load_orchestration_state(state_path)
    skips = _SkipTracker()
    if data is None:
        return _state_report(
            policy=normalized,
            dry_run=dry_run,
            missing=True,
            changed=False,
            bytes_before=0,
            bytes_after=0,
            counts=_empty_state_counts(),
            skips=skips,
        )

    bytes_before = len(raw)
    index = _StateIndex(data)
    archive_run_ids = _plan_run_archival(
        index, data, normalized, skips)
    kept = _plan_entity_retention(
        index, archive_run_ids, normalized, skips)
    final_data, archive_payload, counts = _build_state_payloads(
        index, data, normalized, archive_run_ids, kept, moment)
    changed = any(
        counts.get(key, 0) > 0 for key in (
            "archivedRuns", "archivedTasks", "archivedDispatches",
            "archivedMessages", "archivedGates", "archivedHandoffs",
            "archivedQueue", "archivedBindings",
        )
    )
    after_payload = _state_bytes(final_data, bytes_before)
    bytes_after = len(after_payload) if changed else bytes_before
    archive_dir = state_path.parent / ARCHIVE_DIR_NAME
    planned: Optional[Path] = None
    written: Optional[Path] = None

    if changed:
        _ensure_private_dir(archive_dir, create=False)
        planned = _next_archive_path(archive_dir, moment)

    if changed and not dry_run:
        current = _read_regular_file_bytes(
            state_path, "orchestration.json")
        if current != raw:
            raise RetentionError(
                "orchestration.json changed during retention",
                code="state_changed",
            )
        _ensure_private_dir(archive_dir, create=True)
        planned = _next_archive_path(archive_dir, moment)
        _atomic_write_bytes(planned, _json_bytes(archive_payload))
        current = _read_regular_file_bytes(
            state_path, "orchestration.json")
        if current != raw:
            raise RetentionError(
                "orchestration.json changed before atomic replacement",
                code="state_changed",
            )
        _atomic_write_bytes(state_path, after_payload)
        written = planned

    return _state_report(
        policy=normalized,
        dry_run=dry_run,
        missing=False,
        changed=changed,
        bytes_before=bytes_before,
        bytes_after=bytes_after,
        counts=counts,
        skips=skips,
        archive_path=str(written) if written is not None else None,
        planned_archive_path=str(planned) if planned is not None else None,
    )


def _validate_log_params(max_bytes: Any, backups: Any) -> Tuple[int, int]:
    normalized_max = _coerce_limit(max_bytes, "max_bytes")
    normalized_backups = _coerce_limit(backups, "backups")
    assert normalized_max is not None
    assert normalized_backups is not None
    return normalized_max, normalized_backups


def _backup_path(path: Path, index: int) -> Path:
    return Path(str(path) + ".%d" % int(index))


def _log_report(
        path: Path,
        max_bytes: int,
        backups: int,
        *,
        dry_run: bool = False,
        rotated: bool = False,
        would_rotate: bool = False,
        skipped: bool = True,
        reason: str = "",
        bytes_before: int = 0,
        bytes_after: int = 0,
) -> Dict[str, Any]:
    return {
        "ok": True,
        "path": str(path),
        "dryRun": bool(dry_run),
        "rotated": bool(rotated),
        "wouldRotate": bool(would_rotate),
        "skipped": bool(skipped),
        "reason": reason,
        "bytesBefore": int(bytes_before),
        "bytesAfter": int(bytes_after),
        "maxBytes": int(max_bytes),
        "backups": int(backups),
    }


def _rotate_log_file_impl(
        path: Any,
        max_bytes: Any,
        backups: Any = 3,
        dry_run: bool = False,
) -> Dict[str, Any]:
    normalized_max, normalized_backups = _validate_log_params(
        max_bytes, backups)
    log_path = Path(os.fsdecode(path)).expanduser()
    try:
        info = log_path.lstat()
    except FileNotFoundError:
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, reason="missing")
    except OSError as exc:
        raise RetentionError(
            "unable to inspect log file %s (%s)" % (
                log_path.name, exc.strerror or exc.__class__.__name__),
            code="log_inspect_failed",
        )

    if stat.S_ISLNK(info.st_mode):
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, reason="symlink")
    if not stat.S_ISREG(info.st_mode):
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, reason="not_regular")
    size = int(info.st_size)
    if size == 0:
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, bytes_before=0, bytes_after=0,
            reason="empty")
    if size <= normalized_max:
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, bytes_before=size, bytes_after=size,
            reason="below_limit")
    if normalized_backups == 0:
        return _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=dry_run, bytes_before=size, bytes_after=size,
            reason="no_backups")

    backup_paths = [
        _backup_path(log_path, index)
        for index in range(1, normalized_backups + 1)
    ]
    for backup in backup_paths:
        try:
            backup_info = backup.lstat()
        except FileNotFoundError:
            continue
        except OSError as exc:
            raise RetentionError(
                "unable to inspect log backup %s (%s)" % (
                    backup.name, exc.strerror or exc.__class__.__name__),
                code="log_inspect_failed",
            )
        if stat.S_ISLNK(backup_info.st_mode):
            return _log_report(
                log_path, normalized_max, normalized_backups,
                dry_run=dry_run, bytes_before=size, bytes_after=size,
                reason="backup_symlink")
        if not stat.S_ISREG(backup_info.st_mode):
            return _log_report(
                log_path, normalized_max, normalized_backups,
                dry_run=dry_run, bytes_before=size, bytes_after=size,
                reason="backup_not_regular")

    if dry_run:
        report = _log_report(
            log_path, normalized_max, normalized_backups,
            dry_run=True, would_rotate=True, skipped=False,
            reason="would_rotate", bytes_before=size, bytes_after=0)
        report["backupPaths"] = [
            str(backup) for backup in backup_paths if _lexists(backup)
        ]
        return report

    try:
        for index in range(normalized_backups, 1, -1):
            source = _backup_path(log_path, index - 1)
            destination = _backup_path(log_path, index)
            if _lexists(source):
                _atomic_replace(str(source), str(destination))
                os.chmod(str(destination), 0o600)
        first_backup = backup_paths[0]
        _atomic_replace(str(log_path), str(first_backup))
        os.chmod(str(first_backup), 0o600)
        for backup in backup_paths:
            if _lexists(backup):
                os.chmod(str(backup), 0o600)
        _fsync_directory(log_path.parent)
    except OSError as exc:
        raise RetentionError(
            "unable to rotate log file %s (%s)" % (
                log_path.name, exc.strerror or exc.__class__.__name__),
            code="log_rotate_failed",
        )

    report = _log_report(
        log_path, normalized_max, normalized_backups,
        dry_run=False, rotated=True, skipped=False,
        reason="rotated", bytes_before=size, bytes_after=0)
    report["backupPaths"] = [
        str(backup) for backup in backup_paths if _lexists(backup)
    ]
    return report


def rotate_log_file(
        path: Any,
        max_bytes: int,
        backups: int = 3,
) -> Dict[str, Any]:
    """Rotate one regular log file into bounded ``.1``..``.N`` backups.

    Missing, empty, below-limit, non-regular and symlink paths are skipped
    safely without following the link.  Rotated backups are mode 0600 and
    moved with atomic ``os.replace`` calls.
    """
    return _rotate_log_file_impl(path, max_bytes, backups, dry_run=False)


def _safe_exception_summary(exc: BaseException) -> str:
    if isinstance(exc, OSError):
        return exc.strerror or exc.__class__.__name__
    text = str(exc).strip()
    return text or exc.__class__.__name__


def _empty_log_dir_report(
        log_dir: Path,
        max_bytes: int,
        backups: int,
        patterns: Sequence[str],
        max_files: int,
        *,
        dry_run: bool,
        reason: str = "",
) -> Dict[str, Any]:
    return {
        "ok": True,
        "logDir": str(log_dir),
        "dryRun": bool(dry_run),
        "reason": reason,
        "patterns": list(patterns),
        "maxBytes": int(max_bytes),
        "backups": int(backups),
        "maxFiles": int(max_files),
        "matched": 0,
        "considered": 0,
        "processed": 0,
        "rotated": 0,
        "wouldRotate": 0,
        "skipped": 0,
        "unchanged": 0,
        "skippedSymlinks": 0,
        "skippedNonRegular": 0,
        "truncated": False,
        "unprocessed": 0,
        "bytesBefore": 0,
        "bytesAfter": 0,
        "files": [],
        "errors": [],
        "errorDetails": [],
    }


def _prune_log_dir_impl(
        log_dir: Any,
        max_bytes: Any,
        backups: Any,
        patterns: Any,
        max_files: Any,
        *,
        dry_run: bool,
) -> Dict[str, Any]:
    normalized_max, normalized_backups = _validate_log_params(
        max_bytes, backups)
    normalized_patterns = _normalize_patterns(patterns)
    normalized_limit = _coerce_limit(max_files, "max_files")
    assert normalized_limit is not None
    normalized_limit = max(1, min(
        int(normalized_limit), MAX_LOG_FILES))
    directory = Path(log_dir).expanduser()

    try:
        info = directory.lstat()
    except FileNotFoundError:
        return _empty_log_dir_report(
            directory, normalized_max, normalized_backups,
            normalized_patterns, normalized_limit,
            dry_run=dry_run, reason="missing")
    except OSError as exc:
        report = _empty_log_dir_report(
            directory, normalized_max, normalized_backups,
            normalized_patterns, normalized_limit,
            dry_run=dry_run, reason="inspect_failed")
        message = "unable to inspect log directory %s (%s)" % (
            directory.name, _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_dir",
            "code": "log_inspect_failed",
            "message": message,
        })
        return report

    if stat.S_ISLNK(info.st_mode):
        return _empty_log_dir_report(
            directory, normalized_max, normalized_backups,
            normalized_patterns, normalized_limit,
            dry_run=dry_run, reason="symlink")
    if not stat.S_ISDIR(info.st_mode):
        return _empty_log_dir_report(
            directory, normalized_max, normalized_backups,
            normalized_patterns, normalized_limit,
            dry_run=dry_run, reason="not_directory")

    try:
        names = sorted(entry.name for entry in directory.iterdir())
    except OSError as exc:
        report = _empty_log_dir_report(
            directory, normalized_max, normalized_backups,
            normalized_patterns, normalized_limit,
            dry_run=dry_run, reason="list_failed")
        message = "unable to list log directory %s (%s)" % (
            directory.name, _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_dir",
            "code": "log_list_failed",
            "message": message,
        })
        return report

    matched = [
        name for name in names
        if any(fnmatch.fnmatchcase(name, pattern)
               for pattern in normalized_patterns)
    ]
    considered = matched[:normalized_limit]
    report = _empty_log_dir_report(
        directory, normalized_max, normalized_backups,
        normalized_patterns, normalized_limit,
        dry_run=dry_run, reason="ok")
    report["matched"] = len(matched)
    report["considered"] = len(considered)
    report["truncated"] = len(matched) > len(considered)
    report["unprocessed"] = len(matched) - len(considered)

    for name in considered:
        child = directory / name
        try:
            child_info = child.lstat()
        except FileNotFoundError:
            report["skipped"] += 1
            continue
        except OSError as exc:
            message = "unable to inspect log %s (%s)" % (
                name, _safe_exception_summary(exc))
            report["errors"].append(message)
            report["errorDetails"].append({
                "stage": "log",
                "code": "log_inspect_failed",
                "message": message,
            })
            continue
        if stat.S_ISLNK(child_info.st_mode):
            report["skipped"] += 1
            report["skippedSymlinks"] += 1
            continue
        if not stat.S_ISREG(child_info.st_mode):
            report["skipped"] += 1
            report["skippedNonRegular"] += 1
            continue

        report["processed"] += 1
        try:
            if dry_run:
                file_report = _rotate_log_file_impl(
                    child, normalized_max, normalized_backups, dry_run=True)
            else:
                file_report = rotate_log_file(
                    child, normalized_max, normalized_backups)
        except Exception as exc:
            message = "log rotation failed for %s: %s" % (
                name, _safe_exception_summary(exc))
            report["errors"].append(message)
            report["errorDetails"].append({
                "stage": "log",
                "code": getattr(exc, "code", "log_rotate_failed"),
                "message": message,
                "file": name,
            })
            report["skipped"] += 1
            continue

        report["files"].append(file_report)
        report["bytesBefore"] += int(file_report.get("bytesBefore") or 0)
        report["bytesAfter"] += int(file_report.get("bytesAfter") or 0)
        if file_report.get("rotated"):
            report["rotated"] += 1
        elif file_report.get("wouldRotate"):
            report["wouldRotate"] += 1
            report["skipped"] += 1
        else:
            report["skipped"] += 1
            report["unchanged"] += 1

    report["ok"] = not report["errors"]
    return report


def prune_log_dir(
        log_dir: Any,
        max_bytes: int,
        backups: int = 3,
        patterns: Sequence[str] = DEFAULT_LOG_PATTERNS,
) -> Dict[str, Any]:
    """Rotate bounded regular log files directly inside ``log_dir``.

    Symlinks and non-regular entries are skipped.  At most
    ``retention.MAX_LOG_FILES`` matching entries are considered per call.
    """
    return _prune_log_dir_impl(
        log_dir,
        max_bytes,
        backups,
        patterns,
        MAX_LOG_FILES,
        dry_run=False,
    )


def _log_archive_name_matches(
        name: str, patterns: Sequence[str]) -> bool:
    """Return True for a matching log or its numeric rotation backup.

    A candidate matches any pattern directly (default ``*.log``) or is
    ``<base>.<positive integer>`` where ``<base>`` matches a pattern, so
    ``agent.log.1`` / ``agent.log.2`` are included while ``.log.0``,
    ``.log.tmp``, ``.log.bak`` and ``.log.1.gz`` are not.
    """
    if any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns):
        return True
    base, separator, suffix = name.rpartition(".")
    if not separator or not base:
        return False
    if not (suffix.isascii() and suffix.isdigit()):
        return False
    if int(suffix) < 1:
        return False
    return any(fnmatch.fnmatchcase(base, pattern) for pattern in patterns)


def _next_log_archive_path(
        archive_dir: Path, moment: datetime.datetime) -> Path:
    stamp = _archive_stamp(moment)
    candidate = archive_dir / ("logs-%s.tar.gz" % stamp)
    suffix = 1
    while _lexists(candidate):
        candidate = archive_dir / (
            "logs-%s-%d.tar.gz" % (stamp, suffix))
        suffix += 1
    return candidate


def _empty_log_archive_report(
        log_dir: Path,
        archive_dir: Path,
        keep_files: int,
        archive_days: int,
        patterns: Sequence[str],
        *,
        dry_run: bool,
        reason: str = "",
) -> Dict[str, Any]:
    return {
        "ok": True,
        "logDir": str(log_dir),
        "archiveDir": str(archive_dir),
        "dryRun": bool(dry_run),
        "reason": reason,
        "patterns": list(patterns),
        "keepFiles": int(keep_files),
        "archiveDays": int(archive_days),
        "matched": 0,
        "kept": 0,
        "archived": 0,
        "archivedBytes": 0,
        "wouldArchive": 0,
        "wouldArchiveBytes": 0,
        "archivePath": "",
        "plannedArchivePath": "",
        "archiveBytes": 0,
        "skippedSymlinks": 0,
        "skippedNonRegular": 0,
        "files": [],
        "errors": [],
        "errorDetails": [],
    }


def _archive_file_entry(
        item: Mapping[str, Any],
        action: str,
        *,
        removed: bool = False,
        error: str = "",
) -> Dict[str, Any]:
    entry: Dict[str, Any] = {
        "name": str(item["name"]),
        "bytes": int(item["bytes"]),
        "action": action,
        "removed": bool(removed),
    }
    if error:
        entry["error"] = error
    return entry


def _sync_file(path: Path) -> None:
    try:
        fd = os.open(str(path), os.O_RDWR)
    except OSError:
        fd = os.open(str(path), os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write_log_archive(
        path: Path, items: Sequence[Mapping[str, Any]]) -> None:
    with tarfile.open(str(path), "w:gz") as archive:
        for item in items:
            archive.add(
                str(item["path"]),
                arcname=str(item["name"]),
                recursive=False,
            )


def _verify_log_archive(
        path: Path, expected_sizes: Mapping[str, int]) -> None:
    try:
        with tarfile.open(str(path), "r:gz") as archive:
            members = archive.getmembers()
    except (OSError, EOFError, tarfile.TarError) as exc:
        raise RetentionError(
            "unable to reopen log archive (%s)" % (
                _safe_exception_summary(exc)),
            code="log_archive_verify_failed",
        )
    expected_names = set(expected_sizes)
    if len(members) != len(expected_names):
        raise RetentionError(
            "log archive member count mismatch (%d != %d)" % (
                len(members), len(expected_names)),
            code="log_archive_verify_failed",
        )
    if set(member.name for member in members) != expected_names:
        raise RetentionError(
            "log archive member names mismatch",
            code="log_archive_verify_failed",
        )
    for member in members:
        expected = expected_sizes.get(member.name)
        if expected is None:
            raise RetentionError(
                "log archive contains unexpected member %s" % member.name,
                code="log_archive_verify_failed",
            )
        if not member.isreg():
            raise RetentionError(
                "log archive member %s is not a regular file" % member.name,
                code="log_archive_verify_failed",
            )
        if int(member.size) != int(expected):
            raise RetentionError(
                "log archive member %s size mismatch (%d != %d)" % (
                    member.name, int(member.size), int(expected)),
                code="log_archive_verify_failed",
            )


def archive_old_logs(
        log_dir: Any,
        archive_dir: Any,
        *,
        keep_files: Any = DEFAULT_LOG_KEEP_FILES,
        archive_days: Any = DEFAULT_LOG_ARCHIVE_DAYS,
        patterns: Any = DEFAULT_LOG_PATTERNS,
        now: Any = None,
        dry_run: bool = False,
) -> Dict[str, Any]:
    """Archive old regular logs into a verified ``.tar.gz`` then unlink them.

    Candidates are regular files whose name matches any pattern (default
    ``*.log``) or is a numeric rotation backup of a matching name, i.e.
    ``<base>.<positive integer>`` such as ``cr-x-agent.log.1`` /
    ``.log.2``; ``.log.0``, ``.log.tmp``, ``.log.bak`` and ``.log.1.gz`` do
    not match.  The newest ``keep_files`` candidates are kept; older-than
    ``archive_days`` candidates are archived even when inside the newest
    window.  ``keep_files == 0`` disables the count rule and
    ``archive_days == 0`` disables the age rule, so ``0/0`` archives
    nothing.  Archive members keep their original file names (for example
    ``cr-x-agent.log.1``).  The archive is written to a private ``*.tmp``
    file, reopened and verified (member count, names and sizes), atomically
    renamed, and only then are the originals unlinked.  Any write/verify
    failure leaves every original file intact.
    """
    normalized_keep = _coerce_limit(keep_files, "keep_files")
    normalized_days = _coerce_limit(archive_days, "archive_days")
    assert normalized_keep is not None
    assert normalized_days is not None
    normalized_patterns = _normalize_patterns(patterns)
    moment = _coerce_now(now)
    directory = Path(os.fsdecode(log_dir)).expanduser()
    archive_directory = Path(os.fsdecode(archive_dir)).expanduser()

    def base_report(reason: str) -> Dict[str, Any]:
        return _empty_log_archive_report(
            directory, archive_directory, normalized_keep, normalized_days,
            normalized_patterns, dry_run=dry_run, reason=reason)

    try:
        info = directory.lstat()
    except FileNotFoundError:
        return base_report("missing")
    except OSError as exc:
        report = base_report("inspect_failed")
        message = "unable to inspect log directory %s (%s)" % (
            directory.name, _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_archive",
            "code": "log_inspect_failed",
            "message": message,
        })
        return report

    if stat.S_ISLNK(info.st_mode):
        return base_report("symlink")
    if not stat.S_ISDIR(info.st_mode):
        return base_report("not_directory")

    try:
        names = sorted(entry.name for entry in directory.iterdir())
    except OSError as exc:
        report = base_report("list_failed")
        message = "unable to list log directory %s (%s)" % (
            directory.name, _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_archive",
            "code": "log_list_failed",
            "message": message,
        })
        return report

    report = base_report("ok")
    candidates: List[Tuple[float, str, Path, int]] = []
    for name in names:
        if not _log_archive_name_matches(name, normalized_patterns):
            continue
        path = directory / name
        try:
            child_info = path.lstat()
        except FileNotFoundError:
            continue
        except OSError as exc:
            message = "unable to inspect log %s (%s)" % (
                name, _safe_exception_summary(exc))
            report["errors"].append(message)
            report["errorDetails"].append({
                "stage": "log_archive",
                "code": "log_inspect_failed",
                "message": message,
                "file": name,
            })
            continue
        if stat.S_ISLNK(child_info.st_mode):
            report["skippedSymlinks"] += 1
            continue
        if not stat.S_ISREG(child_info.st_mode):
            report["skippedNonRegular"] += 1
            continue
        candidates.append((
            float(child_info.st_mtime), name, path, int(child_info.st_size)))

    candidates.sort(key=lambda item: (-item[0], item[1]))
    report["matched"] = len(candidates)

    cutoff: Optional[float] = None
    if normalized_days > 0:
        cutoff = moment.timestamp() - float(normalized_days) * 86400.0
    archive_names: Set[str] = set()
    if normalized_keep > 0 or cutoff is not None:
        for index, (mtime, name, _path, _size) in enumerate(candidates):
            too_many = (
                normalized_keep > 0 and index >= normalized_keep)
            too_old = cutoff is not None and mtime < cutoff
            if too_many or too_old:
                archive_names.add(name)

    archive_items: List[Dict[str, Any]] = [
        {"name": name, "path": path, "bytes": size}
        for _mtime, name, path, size in candidates
        if name in archive_names
    ]
    kept_items: List[Dict[str, Any]] = [
        {"name": name, "path": path, "bytes": size}
        for _mtime, name, path, size in candidates
        if name not in archive_names
    ]
    report["kept"] = len(kept_items)
    archives_bytes = sum(int(item["bytes"]) for item in archive_items)

    if not archive_items:
        report["files"] = [
            _archive_file_entry(item, "kept") for item in kept_items
        ]
        report["ok"] = not report["errors"]
        return report

    try:
        _ensure_private_dir(archive_directory, create=False)
    except Exception as exc:
        message = "unable to use archive directory %s (%s)" % (
            archive_directory.name, _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_archive",
            "code": getattr(exc, "code", "log_archive_failed"),
            "message": message,
        })
        report["kept"] = len(candidates)
        report["files"] = (
            [_archive_file_entry(item, "kept") for item in archive_items] +
            [_archive_file_entry(item, "kept") for item in kept_items]
        )
        return report

    if dry_run:
        planned = _next_log_archive_path(archive_directory, moment)
        report["plannedArchivePath"] = str(planned)
        report["wouldArchive"] = len(archive_items)
        report["wouldArchiveBytes"] = int(archives_bytes)
        report["files"] = (
            [_archive_file_entry(item, "would_archive")
             for item in archive_items] +
            [_archive_file_entry(item, "kept") for item in kept_items]
        )
        report["ok"] = not report["errors"]
        return report

    expected_sizes = {
        str(item["name"]): int(item["bytes"]) for item in archive_items
    }
    tmp_path: Optional[Path] = None
    final_path: Optional[Path] = None
    phase = "write"
    try:
        _ensure_private_dir(archive_directory, create=True)
        planned = _next_log_archive_path(archive_directory, moment)
        report["plannedArchivePath"] = str(planned)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(archive_directory),
            prefix="." + planned.name + ".",
            suffix=".tmp",
        )
        os.close(fd)
        tmp_path = Path(tmp_name)
        os.chmod(str(tmp_path), 0o600)
        _write_log_archive(tmp_path, archive_items)
        os.chmod(str(tmp_path), 0o600)
        _sync_file(tmp_path)
        phase = "verify"
        _verify_log_archive(tmp_path, expected_sizes)
        phase = "publish"
        _atomic_replace(str(tmp_path), str(planned))
        tmp_path = None
        try:
            os.chmod(str(planned), 0o600)
        except OSError:
            pass
        _fsync_directory(archive_directory)
        final_path = planned
    except Exception as exc:
        if tmp_path is not None and _lexists(tmp_path):
            try:
                os.unlink(str(tmp_path))
            except OSError:
                pass
        verify_failed = phase == "verify"
        code = (
            "log_archive_verify_failed" if verify_failed
            else "log_archive_failed"
        )
        message = "log archive %s failed: %s" % (
            "verification" if verify_failed else "write",
            _safe_exception_summary(exc))
        report["ok"] = False
        report["errors"].append(message)
        report["errorDetails"].append({
            "stage": "log_archive",
            "code": code,
            "message": message,
        })
        report["kept"] = len(candidates)
        report["archived"] = 0
        report["archivedBytes"] = 0
        report["wouldArchive"] = 0
        report["wouldArchiveBytes"] = 0
        report["archivePath"] = ""
        report["archiveBytes"] = 0
        report["files"] = (
            [_archive_file_entry(item, "kept") for item in archive_items] +
            [_archive_file_entry(item, "kept") for item in kept_items]
        )
        return report

    assert final_path is not None
    try:
        archive_size = int(final_path.stat().st_size)
    except OSError:
        archive_size = 0
    report["archivePath"] = str(final_path)
    report["archiveBytes"] = archive_size
    report["archived"] = len(archive_items)
    report["archivedBytes"] = int(archives_bytes)
    report["wouldArchive"] = 0
    report["wouldArchiveBytes"] = 0

    removed_names: Set[str] = set()
    unlink_errors: Dict[str, str] = {}
    for item in archive_items:
        name = str(item["name"])
        try:
            os.unlink(str(item["path"]))
        except FileNotFoundError:
            removed_names.add(name)
        except OSError as exc:
            message = "unable to remove archived log %s (%s)" % (
                name, _safe_exception_summary(exc))
            unlink_errors[name] = message
            report["errors"].append(message)
            report["errorDetails"].append({
                "stage": "log_archive",
                "code": "log_archive_unlink_failed",
                "message": message,
                "file": name,
            })
        else:
            removed_names.add(name)
    _fsync_directory(directory)
    report["files"] = (
        [
            _archive_file_entry(
                item,
                "archived",
                removed=str(item["name"]) in removed_names,
                error=unlink_errors.get(str(item["name"]), ""),
            )
            for item in archive_items
        ] +
        [_archive_file_entry(item, "kept") for item in kept_items]
    )
    report["ok"] = not report["errors"]
    return report


def _normalize_log_dirs(log_dir: Any) -> List[Path]:
    if log_dir is None:
        return []
    if isinstance(log_dir, (str, bytes, os.PathLike)):
        return [Path(os.fsdecode(log_dir)).expanduser()]
    if isinstance(log_dir, (list, tuple)):
        out: List[Path] = []
        for item in log_dir:
            if not isinstance(item, (str, bytes, os.PathLike)):
                raise RetentionError(
                    "log_dir entries must be paths",
                    code="invalid_log_dir",
                )
            out.append(Path(os.fsdecode(item)).expanduser())
        return out
    raise RetentionError(
        "log_dir must be a path or a sequence of paths",
        code="invalid_log_dir",
    )


_APPROVAL_RUNS_COLUMNS = ("id", "worktree_path", "started_at")


def _empty_approval_section_report() -> Dict[str, Any]:
    return {
        "candidates": [],
        "wouldArchive": 0,
        "archived": 0,
        "bytes": 0,
        "archivePath": "",
        "archiveBytes": 0,
        "errors": [],
    }


def _empty_approval_report() -> Dict[str, Any]:
    return {
        "logs": _empty_approval_section_report(),
        "worktrees": _empty_approval_section_report(),
    }


def _approval_categories_selected(categories: Any) -> bool:
    if categories is None:
        return True
    if isinstance(categories, str):
        raw = categories.strip()
        return not raw or raw == "approval"
    if isinstance(categories, (list, tuple, set)):
        items = [
            item.strip() for item in categories
            if isinstance(item, str) and item.strip()
        ]
        return (not items) or ("approval" in items)
    return True


def _load_waiting_approval_runs(
        state_dir: Any, errors: List[str]) -> List[Dict[str, Any]]:
    root = Path(os.fsdecode(state_dir)).expanduser()
    db_path = root / "agent-office.db"
    try:
        info = db_path.lstat()
    except OSError:
        return []
    if not stat.S_ISREG(info.st_mode):
        return []
    connection = None
    rows: List[Any] = []
    try:
        connection = sqlite3.connect(str(db_path), timeout=15)
        tables = {
            str(row[0]) for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' "
                "AND name = 'runs'").fetchall()
        }
        if "runs" not in tables:
            return []
        columns = {
            str(row[1]) for row in connection.execute(
                "PRAGMA table_info(runs)").fetchall()
        }
        if not set(_APPROVAL_RUNS_COLUMNS) <= columns:
            return []
        rows = connection.execute(
            "SELECT id, worktree_path, started_at FROM runs "
            "WHERE status = 'waiting_approval' ORDER BY id").fetchall()
    except Exception as exc:
        errors.append(
            "unable to read waiting_approval runs: %s" %
            _safe_exception_summary(exc))
        return []
    finally:
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass
    out: List[Dict[str, Any]] = []
    for row in rows:
        try:
            row_id = "" if row[0] is None else str(row[0])
            raw_path = row[1] if isinstance(row[1], str) else ""
            started_raw = row[2]
        except (IndexError, TypeError):
            continue
        out.append({
            "id": row_id,
            "worktree_path": raw_path,
            "started_at": started_raw,
        })
    return out


def _approval_run_candidates(
        state_dir: Any, moment: datetime.datetime, days: int,
        errors: List[str]) -> List[Dict[str, Any]]:
    if int(days) <= 0:
        return []
    cutoff_seconds = float(days) * 86400.0
    candidates: List[Dict[str, Any]] = []
    seen: Set[Tuple[str, str]] = set()
    for row in _load_waiting_approval_runs(state_dir, errors):
        raw_path = row.get("worktree_path") or ""
        if not isinstance(raw_path, str):
            continue
        trimmed = raw_path.strip()
        if not trimmed:
            continue
        basename = os.path.basename(trimmed.rstrip("/"))
        if not basename or basename in (".", ".."):
            continue
        started = _timestamp_epoch(row.get("started_at"))
        if started is None:
            continue
        if moment.timestamp() - started < cutoff_seconds:
            continue
        token = (basename, trimmed)
        if token in seen:
            continue
        seen.add(token)
        candidates.append({
            "id": row.get("id") or "",
            "worktree_path": trimmed,
            "basename": basename,
            "startedAt": row.get("started_at"),
        })
    candidates.sort(key=lambda item: (item["basename"], item["id"]))
    return candidates


def _next_approval_archive_path(
        archive_dir: Path, moment: datetime.datetime, prefix: str) -> Path:
    stamp = _archive_stamp(moment)
    candidate = archive_dir / ("%s-%s.tar.gz" % (prefix, stamp))
    suffix = 2
    while _lexists(candidate):
        candidate = archive_dir / (
            "%s-%s-%d.tar.gz" % (prefix, stamp, suffix))
        suffix += 1
    return candidate


def _approval_log_dirs(state_dir: Any, log_dir: Any) -> List[Path]:
    if log_dir is None:
        return [
            Path(os.fsdecode(state_dir)).expanduser() / "code" / "logs"
        ]
    return _normalize_log_dirs(log_dir)


def _approval_archive_relative(final_path: Path, root: Path) -> str:
    try:
        return str(final_path.relative_to(root))
    except ValueError:
        return final_path.name


def archive_approval_logs(
        state_dir: Any,
        log_dir: Any = None,
        archive_days: Any = DEFAULT_APPROVAL_LOG_ARCHIVE_DAYS,
        now: Any = None,
        dry_run: bool = False,
) -> Dict[str, Any]:
    """Archive logs of long-waiting ``waiting_approval`` runs.

    Candidates are regular files in ``log_dir`` named
    ``<worktree-basename>-*`` for runs whose ``started_at`` is older than
    ``archive_days`` days.  Files are packed into a verified private
    ``archive/logs-<stamp>.tar.gz`` before the originals are unlinked.
    """
    report = _empty_approval_section_report()
    if archive_days is None:
        archive_days = DEFAULT_APPROVAL_LOG_ARCHIVE_DAYS
    days = _normalize_bounded_limit(
        archive_days, "approvalLogArchiveDays",
        0, MAX_APPROVAL_ARCHIVE_DAYS)
    moment = _coerce_now(now)
    if days <= 0:
        return report
    errors: List[str] = report["errors"]
    root = Path(os.fsdecode(state_dir)).expanduser()
    candidates = _approval_run_candidates(root, moment, days, errors)
    basenames = sorted({item["basename"] for item in candidates})
    if not basenames:
        return report
    items_by_name: Dict[str, Dict[str, Any]] = {}
    for directory in _approval_log_dirs(state_dir, log_dir):
        try:
            info = directory.lstat()
        except OSError:
            continue
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            continue
        try:
            names = sorted(entry.name for entry in directory.iterdir())
        except OSError as exc:
            errors.append("unable to list log directory %s: %s" % (
                directory.name, _safe_exception_summary(exc)))
            continue
        for name in names:
            if name in items_by_name:
                continue
            if not any(
                    name.startswith(base + "-") or
                    name.startswith(base + ".")
                    for base in basenames):
                continue
            path = directory / name
            try:
                child_info = path.lstat()
            except OSError:
                continue
            if (stat.S_ISLNK(child_info.st_mode) or
                    not stat.S_ISREG(child_info.st_mode)):
                continue
            items_by_name[name] = {
                "name": name,
                "path": path,
                "bytes": int(child_info.st_size),
            }
    archive_items = [items_by_name[name] for name in sorted(items_by_name)]
    report["candidates"] = [item["name"] for item in archive_items]
    report["bytes"] = sum(int(item["bytes"]) for item in archive_items)
    if not archive_items:
        return report
    if dry_run:
        report["wouldArchive"] = len(archive_items)
        return report

    archive_dir = root / ARCHIVE_DIR_NAME
    expected_sizes = {
        str(item["name"]): int(item["bytes"]) for item in archive_items
    }
    tmp_path: Optional[Path] = None
    final_path: Optional[Path] = None
    phase = "write"
    try:
        _ensure_private_dir(archive_dir, create=True)
        planned = _next_approval_archive_path(archive_dir, moment, "logs")
        fd, tmp_name = tempfile.mkstemp(
            dir=str(archive_dir),
            prefix="." + planned.name + ".",
            suffix=".tmp",
        )
        os.close(fd)
        tmp_path = Path(tmp_name)
        os.chmod(str(tmp_path), 0o600)
        _write_log_archive(tmp_path, archive_items)
        os.chmod(str(tmp_path), 0o600)
        _sync_file(tmp_path)
        phase = "verify"
        _verify_log_archive(tmp_path, expected_sizes)
        phase = "publish"
        _atomic_replace(str(tmp_path), str(planned))
        tmp_path = None
        try:
            os.chmod(str(planned), 0o600)
        except OSError:
            pass
        _fsync_directory(archive_dir)
        final_path = planned
    except Exception as exc:
        if tmp_path is not None and _lexists(tmp_path):
            try:
                os.unlink(str(tmp_path))
            except OSError:
                pass
        message = "approval log archive %s failed: %s" % (
            "verification" if phase == "verify" else "write",
            _safe_exception_summary(exc))
        report["errors"].append(message)
        report["wouldArchive"] = 0
        report["archived"] = 0
        report["archivePath"] = ""
        report["archiveBytes"] = 0
        return report

    try:
        archive_size = int(final_path.stat().st_size)
    except OSError:
        archive_size = 0
    report["archivePath"] = _approval_archive_relative(final_path, root)
    report["archiveBytes"] = archive_size
    archived = 0
    touched_dirs: Set[Path] = set()
    for item in archive_items:
        name = str(item["name"])
        path = item["path"]
        try:
            os.unlink(str(path))
        except FileNotFoundError:
            archived += 1
        except OSError as exc:
            report["errors"].append(
                "unable to remove archived log %s: %s" % (
                    name, _safe_exception_summary(exc)))
        else:
            archived += 1
            touched_dirs.add(path.parent)
    for directory in touched_dirs:
        try:
            _fsync_directory(directory)
        except OSError:
            pass
    report["archived"] = archived
    return report


def _approval_tree_bytes(worktree_dir: Path) -> int:
    """Total original regular-file bytes without following symlinks."""
    total = 0
    stack = [worktree_dir]
    while stack:
        current = stack.pop()
        try:
            names = sorted(os.listdir(str(current)))
        except OSError:
            continue
        for name in names:
            child = current / name
            try:
                info = child.lstat()
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode):
                continue
            if stat.S_ISDIR(info.st_mode):
                stack.append(child)
            elif stat.S_ISREG(info.st_mode):
                total += int(info.st_size)
    return total


def _approval_worktree_members(
        worktree_dir: Path, basename: str) -> List[Dict[str, Any]]:
    members: List[Dict[str, Any]] = []
    for current, dirnames, filenames in os.walk(
            str(worktree_dir), topdown=True, followlinks=False):
        current_path = Path(current)
        kept_dirs = []
        for name in sorted(dirnames):
            child = current_path / name
            try:
                info = child.lstat()
            except OSError:
                continue
            if name in APPROVAL_WORKTREE_EXCLUDED_NAMES:
                continue
            if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
                continue
            kept_dirs.append(name)
        dirnames[:] = kept_dirs
        for name in sorted(filenames):
            child = current_path / name
            try:
                info = child.lstat()
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
                continue
            if name in APPROVAL_WORKTREE_EXCLUDED_NAMES:
                continue
            rel = child.relative_to(worktree_dir).as_posix()
            members.append({
                "name": "worktrees/%s/%s" % (basename, rel),
                "path": child,
                "bytes": int(info.st_size),
            })
    members.sort(key=lambda item: item["name"])
    return members


def _write_worktree_archive(
        path: Path, items: Sequence[Mapping[str, Any]]) -> None:
    with tarfile.open(str(path), "w:gz") as archive:
        for item in items:
            archive.add(
                str(item["path"]),
                arcname=str(item["name"]),
                recursive=False,
            )


def _verify_worktree_archive(
        path: Path, expected: Mapping[str, Mapping[str, Any]]) -> None:
    try:
        with tarfile.open(str(path), "r:gz") as archive:
            members = archive.getmembers()
            by_name: Dict[str, Any] = {}
            for member in members:
                if member.name in by_name:
                    raise RetentionError(
                        "approval worktree archive has duplicate member %s" %
                        member.name,
                        code="approval_worktree_verify_failed")
                by_name[member.name] = member
            if len(members) != len(expected):
                raise RetentionError(
                    "approval worktree archive member count mismatch "
                    "(%d != %d)" % (len(members), len(expected)),
                    code="approval_worktree_verify_failed")
            if set(by_name) != set(expected):
                raise RetentionError(
                    "approval worktree archive member names mismatch",
                    code="approval_worktree_verify_failed")
            for name, item in expected.items():
                member = by_name[name]
                if not member.isreg():
                    raise RetentionError(
                        "approval worktree archive member %s is not a "
                        "regular file" % name,
                        code="approval_worktree_verify_failed")
                if int(member.size) != int(item.get("bytes") or 0):
                    raise RetentionError(
                        "approval worktree archive member %s size mismatch" %
                        name,
                        code="approval_worktree_verify_failed")
                extracted = archive.extractfile(member)
                if extracted is None:
                    raise RetentionError(
                        "approval worktree archive member %s is unreadable" %
                        name,
                        code="approval_worktree_verify_failed")
                try:
                    with open(str(item["path"]), "rb") as source:
                        while True:
                            chunk = extracted.read(65536)
                            if not chunk:
                                break
                            if source.read(len(chunk)) != chunk:
                                raise RetentionError(
                                    "approval worktree archive member %s "
                                    "content mismatch" % name,
                                    code="approval_worktree_verify_failed")
                        if source.read(1):
                            raise RetentionError(
                                "approval worktree archive member %s "
                                "content mismatch" % name,
                                code="approval_worktree_verify_failed")
                finally:
                    try:
                        extracted.close()
                    except Exception:
                        pass
    except RetentionError:
        raise
    except (OSError, EOFError, tarfile.TarError) as exc:
        raise RetentionError(
            "unable to reopen approval worktree archive (%s)" %
            _safe_exception_summary(exc),
            code="approval_worktree_verify_failed")


def archive_approval_worktrees(
        state_dir: Any,
        archive_days: Any = DEFAULT_APPROVAL_WORKTREE_ARCHIVE_DAYS,
        now: Any = None,
        dry_run: bool = False,
) -> Dict[str, Any]:
    """Archive worktrees of long-waiting ``waiting_approval`` runs.

    Only existing directories whose real path is strictly inside
    ``state_dir/code/worktrees`` are considered.  Excluded directories
    (``node_modules``, ``__pycache__``, ``.vite``, ``dist``, ``.git``) and
    symlinks are not packed.  The archive is verified (members and bytes)
    before the candidate directories are removed.  Git is never invoked and
    branches are left untouched.
    """
    report = _empty_approval_section_report()
    if archive_days is None:
        archive_days = DEFAULT_APPROVAL_WORKTREE_ARCHIVE_DAYS
    days = _normalize_bounded_limit(
        archive_days, "approvalWorktreeArchiveDays",
        0, MAX_APPROVAL_ARCHIVE_DAYS)
    moment = _coerce_now(now)
    if days <= 0:
        return report
    errors: List[str] = report["errors"]
    root = Path(os.fsdecode(state_dir)).expanduser()
    candidates = _approval_run_candidates(root, moment, days, errors)
    if not candidates:
        return report
    worktrees_root = root / "code" / "worktrees"
    worktrees_real = os.path.realpath(str(worktrees_root))
    selected: List[Dict[str, Any]] = []
    seen_paths: Set[str] = set()
    for run in candidates:
        raw_path = run["worktree_path"]
        candidate_path = Path(raw_path).expanduser()
        if not candidate_path.is_absolute():
            candidate_path = root / candidate_path
        try:
            info = candidate_path.lstat()
        except OSError:
            continue
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            continue
        real_path = os.path.realpath(str(candidate_path))
        if real_path == worktrees_real:
            continue
        try:
            common = os.path.commonpath([worktrees_real, real_path])
        except ValueError:
            continue
        if common != worktrees_real:
            continue
        if real_path in seen_paths:
            continue
        seen_paths.add(real_path)
        real_dir = Path(real_path)
        members = _approval_worktree_members(real_dir, run["basename"])
        selected.append({
            "path": real_dir,
            "basename": run["basename"],
            "members": members,
            "bytes": _approval_tree_bytes(real_dir),
        })
    selected.sort(key=lambda item: item["basename"])
    report["candidates"] = [item["basename"] for item in selected]
    report["bytes"] = sum(int(item["bytes"]) for item in selected)
    if not selected:
        return report
    if dry_run:
        report["wouldArchive"] = len(selected)
        return report

    expected: Dict[str, Mapping[str, Any]] = {}
    for item in selected:
        for member in item["members"]:
            expected[str(member["name"])] = member
    archive_dir = root / ARCHIVE_DIR_NAME
    tmp_path: Optional[Path] = None
    final_path: Optional[Path] = None
    phase = "write"
    try:
        _ensure_private_dir(archive_dir, create=True)
        planned = _next_approval_archive_path(
            archive_dir, moment, "worktrees")
        fd, tmp_name = tempfile.mkstemp(
            dir=str(archive_dir),
            prefix="." + planned.name + ".",
            suffix=".tmp",
        )
        os.close(fd)
        tmp_path = Path(tmp_name)
        os.chmod(str(tmp_path), 0o600)
        _write_worktree_archive(tmp_path, [
            member
            for item in selected
            for member in item["members"]
        ])
        os.chmod(str(tmp_path), 0o600)
        _sync_file(tmp_path)
        phase = "verify"
        _verify_worktree_archive(tmp_path, expected)
        phase = "publish"
        _atomic_replace(str(tmp_path), str(planned))
        tmp_path = None
        try:
            os.chmod(str(planned), 0o600)
        except OSError:
            pass
        _fsync_directory(archive_dir)
        final_path = planned
    except Exception as exc:
        if tmp_path is not None and _lexists(tmp_path):
            try:
                os.unlink(str(tmp_path))
            except OSError:
                pass
        message = "approval worktree archive %s failed: %s" % (
            "verification" if phase == "verify" else "write",
            _safe_exception_summary(exc))
        report["errors"].append(message)
        report["wouldArchive"] = 0
        report["archived"] = 0
        report["archivePath"] = ""
        report["archiveBytes"] = 0
        return report

    try:
        archive_size = int(final_path.stat().st_size)
    except OSError:
        archive_size = 0
    report["archivePath"] = _approval_archive_relative(final_path, root)
    report["archiveBytes"] = archive_size
    archived = 0
    for item in selected:
        try:
            shutil.rmtree(str(item["path"]))
        except OSError as exc:
            report["errors"].append(
                "unable to remove approval worktree %s: %s" % (
                    item["basename"], _safe_exception_summary(exc)))
        else:
            archived += 1
    try:
        _fsync_directory(worktrees_root)
    except OSError:
        pass
    report["archived"] = archived
    return report


def _empty_state_error_report(
        policy: Mapping[str, Any],
        dry_run: bool,
) -> Dict[str, Any]:
    report = _state_report(
        policy=policy,
        dry_run=dry_run,
        missing=False,
        changed=False,
        bytes_before=0,
        bytes_after=0,
        counts=_empty_state_counts(),
        skips=_SkipTracker(),
    )
    report["ok"] = False
    return report


def _empty_governance_report(dry_run: bool) -> Dict[str, Any]:
    def delete_section() -> Dict[str, Any]:
        return {
            "candidates": [],
            "wouldDelete": 0,
            "deleted": [],
            "bytes": 0,
            "errors": [],
        }

    return {
        "ok": False,
        "dryRun": bool(dry_run),
        "categories": [],
        "archives": delete_section(),
        "backups": delete_section(),
        "bridgeStates": delete_section(),
        "evidence": {
            "candidates": 0,
            "wouldDelete": 0,
            "deleted": 0,
            "bytes": 0,
            "errors": [],
        },
        "databases": {
            "candidates": [],
            "vacuumed": 0,
            "skipped": 0,
            "bytesBefore": 0,
            "bytesAfter": 0,
            "errors": [],
        },
        "freedBytes": 0,
        "wouldFreeBytes": 0,
        "errors": [],
    }


def apply_retention(
        state_dir: Any,
        log_dir: Any = None,
        policy: Optional[Mapping[str, Any]] = None,
        now: Any = None,
        dry_run: bool = False,
        categories: Any = None,
) -> Dict[str, Any]:
    """Run state archive/pruning, bounded log rotation and old-log archiving
    followed by data-governance cleanup.

    A failure in one log file (or even in state archival) is captured in
    ``errors`` so the remaining tasks continue.  ``dry_run`` writes nothing.
    """
    normalized = _normalize_policy(policy)
    moment = _coerce_now(now)
    errors: List[str] = []
    error_details: List[Dict[str, Any]] = []
    archive_root = (
        Path(os.fsdecode(state_dir)).expanduser() / ARCHIVE_DIR_NAME)

    try:
        state_report = archive_orchestration_state(
            state_dir,
            policy=normalized,
            dry_run=dry_run,
            now=moment,
        )
    except Exception as exc:
        message = "state retention failed: %s" % _safe_exception_summary(exc)
        errors.append(message)
        error_details.append({
            "stage": "state",
            "code": getattr(exc, "code", "retention_error"),
            "message": message,
        })
        state_report = _empty_state_error_report(normalized, dry_run)
        state_report["error"] = message

    log_dirs = _normalize_log_dirs(log_dir)
    log_reports: List[Dict[str, Any]] = []
    for directory in log_dirs:
        try:
            log_report = _prune_log_dir_impl(
                directory,
                normalized["logMaxBytes"],
                normalized["logBackups"],
                normalized["logPatterns"],
                normalized["maxLogFiles"],
                dry_run=dry_run,
            )
        except Exception as exc:
            message = "log retention failed for %s: %s" % (
                directory.name, _safe_exception_summary(exc))
            log_report = _empty_log_dir_report(
                directory,
                normalized["logMaxBytes"],
                normalized["logBackups"],
                normalized["logPatterns"],
                normalized["maxLogFiles"],
                dry_run=dry_run,
                reason="error",
            )
            log_report["ok"] = False
            log_report["errors"].append(message)
            log_report["errorDetails"].append({
                "stage": "log_dir",
                "code": getattr(exc, "code", "log_retention_failed"),
                "message": message,
            })
        try:
            archive_report = archive_old_logs(
                directory,
                archive_root,
                keep_files=normalized["logKeepFiles"],
                archive_days=normalized["logArchiveDays"],
                patterns=normalized["logPatterns"],
                now=moment,
                dry_run=dry_run,
            )
        except Exception as exc:
            message = "log archive failed for %s: %s" % (
                directory.name, _safe_exception_summary(exc))
            archive_report = _empty_log_archive_report(
                directory,
                archive_root,
                normalized["logKeepFiles"],
                normalized["logArchiveDays"],
                normalized["logPatterns"],
                dry_run=dry_run,
                reason="error",
            )
            archive_report["ok"] = False
            archive_report["errors"].append(message)
            archive_report["errorDetails"].append({
                "stage": "log_archive",
                "code": getattr(exc, "code", "log_archive_failed"),
                "message": message,
            })
        log_report["archive"] = archive_report
        for message in archive_report.get("errors") or []:
            log_report["errors"].append(str(message))
        for detail in archive_report.get("errorDetails") or []:
            if isinstance(detail, dict):
                log_report["errorDetails"].append(dict(detail))
        log_report["ok"] = not log_report.get("errors")
        log_reports.append(log_report)
        for message in log_report.get("errors") or []:
            errors.append(str(message))
        for detail in log_report.get("errorDetails") or []:
            if isinstance(detail, dict):
                error_details.append(dict(detail))

    approval_report = _empty_approval_report()
    if _approval_categories_selected(categories):
        try:
            approval_logs_report = archive_approval_logs(
                state_dir,
                log_dir,
                normalized["approvalLogArchiveDays"],
                now=moment,
                dry_run=dry_run,
            )
        except Exception as exc:
            approval_logs_report = _empty_approval_section_report()
            approval_logs_report["errors"].append(
                "approval log archive failed: %s" %
                _safe_exception_summary(exc))
        approval_report["logs"] = approval_logs_report
        try:
            approval_worktrees_report = archive_approval_worktrees(
                state_dir,
                normalized["approvalWorktreeArchiveDays"],
                now=moment,
                dry_run=dry_run,
            )
        except Exception as exc:
            approval_worktrees_report = _empty_approval_section_report()
            approval_worktrees_report["errors"].append(
                "approval worktree archive failed: %s" %
                _safe_exception_summary(exc))
        approval_report["worktrees"] = approval_worktrees_report
        for section, code in (
                (approval_logs_report, "approval_log_archive_failed"),
                (approval_worktrees_report,
                 "approval_worktree_archive_failed")):
            for message in section.get("errors") or []:
                errors.append(str(message))
                error_details.append({
                    "stage": "approval",
                    "code": code,
                    "message": str(message),
                })

    try:
        governance_report = data_governance.apply_governance(
            state_dir,
            normalized,
            now=moment,
            dry_run=bool(dry_run),
            categories=categories,
        )
    except Exception as exc:
        message = "governance failed: %s" % _safe_exception_summary(exc)
        errors.append(message)
        error_details.append({
            "stage": "governance",
            "code": getattr(exc, "code", "governance_error"),
            "message": message,
        })
        governance_report = _empty_governance_report(dry_run)
    else:
        for message in governance_report.get("errors") or []:
            errors.append(str(message))
            error_details.append({
                "stage": "governance",
                "code": "governance_error",
                "message": str(message),
            })

    report: Dict[str, Any] = {
        "ok": not errors,
        "dryRun": bool(dry_run),
        "policy": _policy_json(normalized),
        "state": state_report,
        "logs": log_reports,
        "approval": approval_report,
        "governance": governance_report,
        "governanceFreedBytes": int(
            governance_report.get("freedBytes") or 0),
        "governanceWouldFreeBytes": int(
            governance_report.get("wouldFreeBytes") or 0),
        "errors": errors,
        "errorDetails": error_details,
    }
    for key in (
            "changed", "missing", "archivePath", "plannedArchivePath",
            "bytesBefore", "bytesAfter", "bytesSaved", "skipped",
            "skippedByKind", "skipReasons",
            "archivedRuns", "archivedTasks", "archivedDispatches",
            "archivedMessages", "archivedGates", "archivedHandoffs",
            "archivedQueue", "archivedBindings",
            "keptRuns", "keptTasks", "keptDispatches", "keptMessages",
            "keptGates", "keptHandoffs", "keptQueue"):
        report[key] = state_report.get(key)
    report["logsRotated"] = sum(
        int(item.get("rotated") or 0) for item in log_reports)
    report["logsWouldRotate"] = sum(
        int(item.get("wouldRotate") or 0) for item in log_reports)
    report["logFilesMatched"] = sum(
        int(item.get("matched") or 0) for item in log_reports)
    archive_reports = [
        item.get("archive") for item in log_reports
        if isinstance(item.get("archive"), dict)
    ]
    archive_paths = [
        str(item.get("archivePath") or "") for item in archive_reports
        if str(item.get("archivePath") or "")
    ]
    report["logsArchived"] = sum(
        int(item.get("archived") or 0) for item in archive_reports)
    report["logsWouldArchive"] = sum(
        int(item.get("wouldArchive") or 0) for item in archive_reports)
    report["logsArchivedBytes"] = sum(
        int(item.get("archivedBytes") or 0) for item in archive_reports)
    report["logsWouldArchiveBytes"] = sum(
        int(item.get("wouldArchiveBytes") or 0) for item in archive_reports)
    report["logArchivePath"] = archive_paths[0] if archive_paths else ""
    if dry_run:
        archived_for_before = int(report["logsWouldArchiveBytes"] or 0)
        archive_bytes_after = 0
    else:
        archived_for_before = int(report["logsArchivedBytes"] or 0)
        archive_bytes_after = sum(
            int(item.get("archiveBytes") or 0) for item in archive_reports)
    report["logArchiveBytes"] = archive_bytes_after
    report["totalBytesBefore"] = (
        int(state_report.get("bytesBefore") or 0) +
        sum(int(item.get("bytesBefore") or 0) for item in log_reports) +
        archived_for_before
    )
    report["totalBytesAfter"] = (
        int(state_report.get("bytesAfter") or 0) +
        sum(int(item.get("bytesAfter") or 0) for item in log_reports) +
        archive_bytes_after
    )
    report["ok"] = not errors
    return report
