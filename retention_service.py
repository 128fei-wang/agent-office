#!/usr/bin/env python3
"""Scheduled, lock-aware wrapper around retention.apply_retention."""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import data_governance
import retention

DEFAULT_INITIAL_DELAY_SECONDS = 300.0
DEFAULT_INTERVAL_SECONDS = 21600.0
MAX_REPORT_BYTES = 240000
SNAPSHOT_HISTORY_INTERVAL_SECONDS = 300.0
SNAPSHOT_HISTORY_LIMIT = 30

RETENTION_SETTINGS_FILENAME = "data-retention-settings.json"
RETENTION_SETTINGS_VERSION = 1
_MAX_POLICY_INT = 2147483647

_POLICY_SETTING_BOUNDS = {
    "keepRuns": (0, _MAX_POLICY_INT),
    "keepTasks": (0, _MAX_POLICY_INT),
    "keepDispatches": (0, _MAX_POLICY_INT),
    "keepMessages": (0, _MAX_POLICY_INT),
    "keepQueue": (0, _MAX_POLICY_INT),
    "logKeepFiles": (0, _MAX_POLICY_INT),
    "logArchiveDays": (0, _MAX_POLICY_INT),
    "archiveKeepCount": (1, retention.MAX_ARCHIVE_KEEP_COUNT),
    "archiveMaxAgeDays": (1, retention.MAX_ARCHIVE_MAX_AGE_DAYS),
    "backupKeepUpdater": (1, retention.MAX_BACKUP_KEEP_UPDATER),
    "backupKeepOthers": (0, retention.MAX_BACKUP_KEEP_OTHERS),
    "backupMaxAgeDays": (1, retention.MAX_BACKUP_MAX_AGE_DAYS),
    "bridgeStateMaxAgeDays": (1, retention.MAX_BRIDGE_STATE_MAX_AGE_DAYS),
    "evidenceKeepDays": (1, retention.MAX_EVIDENCE_KEEP_DAYS),
    "approvalLogArchiveDays": (0, retention.MAX_APPROVAL_ARCHIVE_DAYS),
    "approvalWorktreeArchiveDays": (
        0, retention.MAX_APPROVAL_ARCHIVE_DAYS),
}
_BOOL_SETTING_KEYS = ("vacuumDatabases",)
_OVERRIDABLE_KEYS = tuple(_POLICY_SETTING_BOUNDS) + _BOOL_SETTING_KEYS

_LOCK = threading.RLock()
_CONFIG: Dict[str, Any] = {}
_STATE: Dict[str, Any] = {
    "lastRunAt": "",
    "lastReport": None,
    "lastError": "",
}
_THREAD: Optional[threading.Thread] = None


class RetentionServiceError(RuntimeError):
    def __init__(self, message: str, code: str = "retention_failed",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "retention_failed")
        self.status = int(status)


def _env_truthy(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    return str(raw).strip().lower() not in ("0", "false", "no", "off")


def _env_float(name: str, default: float, minimum: float = 0.0) -> float:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return max(minimum, value)


def _env_int(name: str, default: Optional[int]) -> Optional[int]:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return value if value >= 0 else default


def policy_from_env() -> Dict[str, Any]:
    policy: Dict[str, Any] = dict(retention.DEFAULT_POLICY)
    mapping = {
        "keepRuns": "AO_RETENTION_KEEP_RUNS",
        "keepTasks": "AO_RETENTION_KEEP_TASKS",
        "keepDispatches": "AO_RETENTION_KEEP_DISPATCHES",
        "keepMessages": "AO_RETENTION_KEEP_MESSAGES",
        "keepQueue": "AO_RETENTION_KEEP_QUEUE",
        "logMaxBytes": "AO_RETENTION_LOG_MAX_BYTES",
        "logBackups": "AO_RETENTION_LOG_BACKUPS",
        "maxLogFiles": "AO_RETENTION_MAX_LOG_FILES",
        "logKeepFiles": "AO_RETENTION_LOG_KEEP_FILES",
        "logArchiveDays": "AO_RETENTION_LOG_ARCHIVE_DAYS",
        "archiveKeepCount": "AO_RETENTION_ARCHIVE_KEEP_COUNT",
        "archiveMaxAgeDays": "AO_RETENTION_ARCHIVE_MAX_AGE_DAYS",
        "backupKeepUpdater": "AO_RETENTION_BACKUP_KEEP_UPDATER",
        "backupKeepOthers": "AO_RETENTION_BACKUP_KEEP_OTHERS",
        "backupMaxAgeDays": "AO_RETENTION_BACKUP_MAX_AGE_DAYS",
        "bridgeStateMaxAgeDays": "AO_RETENTION_BRIDGE_STATE_MAX_AGE_DAYS",
        "evidenceKeepDays": "AO_RETENTION_EVIDENCE_KEEP_DAYS",
        "approvalLogArchiveDays":
            "AO_RETENTION_APPROVAL_LOG_ARCHIVE_DAYS",
        "approvalWorktreeArchiveDays":
            "AO_RETENTION_APPROVAL_WORKTREE_ARCHIVE_DAYS",
    }
    for key, env_name in mapping.items():
        value = _env_int(env_name, None)
        if value is not None:
            policy[key] = value
    return policy


def configure(state_dir: Any, orchestration_getter: Optional[Callable[[], Any]] = None,
              path_env: Optional[Callable[[], str]] = None) -> None:
    with _LOCK:
        _CONFIG.clear()
        _CONFIG.update({
            "state_dir": Path(state_dir).expanduser(),
            "log_dir": Path(state_dir).expanduser() / "code" / "logs",
            "orchestration_getter": orchestration_getter,
            "path_env": path_env,
            "enabled": _env_truthy("AO_RETENTION_ENABLED", True),
            "dry_run": _env_truthy("AO_RETENTION_DRY_RUN", False),
            "interval": _env_float(
                "AO_RETENTION_INTERVAL_SEC", DEFAULT_INTERVAL_SECONDS, 30.0),
            "initial_delay": _env_float(
                "AO_RETENTION_INITIAL_DELAY_SEC", DEFAULT_INITIAL_DELAY_SECONDS, 1.0),
            "policy": policy_from_env(),
        })


def is_configured() -> bool:
    return bool(_CONFIG.get("state_dir"))


def _require_state_dir() -> Path:
    if not is_configured():
        raise RetentionServiceError(
            "retention service is not configured", "not_configured", 503)
    return Path(_CONFIG["state_dir"])


def _settings_path(state_dir: Any) -> Path:
    return Path(state_dir).expanduser() / RETENTION_SETTINGS_FILENAME


def _validate_setting_value(key: str, value: Any) -> Any:
    if key in _BOOL_SETTING_KEYS:
        if not isinstance(value, bool):
            raise RetentionServiceError(
                "%s must be a boolean (true or false)" % key,
                "invalid_settings", 400)
        return value
    minimum, maximum = _POLICY_SETTING_BOUNDS[key]
    if isinstance(value, bool) or not isinstance(value, int):
        raise RetentionServiceError(
            "%s must be an integer between %d and %d" % (
                key, minimum, maximum),
            "invalid_settings", 400)
    if value < minimum or value > maximum:
        raise RetentionServiceError(
            "%s must be between %d and %d" % (key, minimum, maximum),
            "invalid_settings", 400)
    return int(value)


def _clean_overrides(overrides: Any, strict: bool) -> Dict[str, Any]:
    if not isinstance(overrides, dict):
        if strict:
            raise RetentionServiceError(
                "overrides must be an object", "invalid_settings", 400)
        return {}
    cleaned: Dict[str, Any] = {}
    for key, value in overrides.items():
        if not isinstance(key, str) or key not in _OVERRIDABLE_KEYS:
            continue
        if strict:
            cleaned[key] = _validate_setting_value(key, value)
            continue
        try:
            cleaned[key] = _validate_setting_value(key, value)
        except RetentionServiceError:
            continue
    return cleaned


def load_retention_settings(state_dir: Any) -> Dict[str, Any]:
    path = _settings_path(state_dir)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return {"overrides": {}}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {"overrides": {}}
    if not isinstance(data, dict):
        return {"overrides": {}}
    version = data.get("version")
    if isinstance(version, bool) or version not in (
            None, RETENTION_SETTINGS_VERSION):
        return {"overrides": {}}
    overrides = data.get("overrides")
    if not isinstance(overrides, dict):
        return {"overrides": {}}
    return {"overrides": _clean_overrides(overrides, strict=False)}


def save_retention_settings(
        state_dir: Any, overrides: Any) -> Dict[str, Any]:
    if not isinstance(overrides, dict):
        raise RetentionServiceError(
            "overrides must be an object", "invalid_settings", 400)
    cleaned = _clean_overrides(overrides, strict=True)
    path = _settings_path(state_dir)
    payload = {
        "version": RETENTION_SETTINGS_VERSION,
        "overrides": cleaned,
    }
    raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        retention._atomic_write_bytes(path, raw)
    except OSError as exc:
        raise RetentionServiceError(
            "unable to write retention settings: %s" % (
                exc.strerror or exc.__class__.__name__),
            "settings_write_failed", 500)
    return {"overrides": dict(cleaned)}


def effective_policy() -> Dict[str, Any]:
    state_dir = _require_state_dir()
    policy = dict(_CONFIG.get("policy") or retention.DEFAULT_POLICY)
    loaded = load_retention_settings(state_dir)
    policy.update(loaded.get("overrides") or {})
    return policy


def _settings_defaults_payload() -> Dict[str, Any]:
    defaults = dict(retention.DEFAULT_POLICY)
    return {key: defaults[key] for key in _OVERRIDABLE_KEYS}


def _settings_bounds_payload() -> Dict[str, Any]:
    bounds = {
        key: [minimum, maximum]
        for key, (minimum, maximum) in _POLICY_SETTING_BOUNDS.items()
    }
    for key in _BOOL_SETTING_KEYS:
        bounds[key] = [0, 1]
    return bounds


def retention_settings_payload() -> Dict[str, Any]:
    state_dir = _require_state_dir()
    loaded = load_retention_settings(state_dir)
    return {
        "overrides": dict(loaded.get("overrides") or {}),
        "effective": effective_policy(),
        "defaults": _settings_defaults_payload(),
        "bounds": _settings_bounds_payload(),
        "settingsPath": RETENTION_SETTINGS_FILENAME,
    }


def _summary_report(report: Dict[str, Any]) -> Dict[str, Any]:
    state = report.get("state") if isinstance(report.get("state"), dict) else {}
    logs = report.get("logs") if isinstance(report.get("logs"), list) else []
    rotated = 0
    for item in logs:
        if isinstance(item, dict):
            rotated += int(item.get("rotated") or 0)
    logs_archived = int(report.get("logsArchived") or 0)
    logs_would_archive = int(report.get("logsWouldArchive") or 0)
    archived_bytes = int(report.get("logsArchivedBytes") or 0)
    would_archive_bytes = int(report.get("logsWouldArchiveBytes") or 0)
    if "logArchiveBytes" in report:
        log_archive_bytes = int(report.get("logArchiveBytes") or 0)
    else:
        log_archive_bytes = int(archived_bytes or would_archive_bytes or 0)
    governance = (
        report.get("governance")
        if isinstance(report.get("governance"), dict) else {})
    archives = (
        governance.get("archives")
        if isinstance(governance.get("archives"), dict) else {})
    backups = (
        governance.get("backups")
        if isinstance(governance.get("backups"), dict) else {})
    bridge_states = (
        governance.get("bridgeStates")
        if isinstance(governance.get("bridgeStates"), dict) else {})
    evidence = (
        governance.get("evidence")
        if isinstance(governance.get("evidence"), dict) else {})
    databases = (
        governance.get("databases")
        if isinstance(governance.get("databases"), dict) else {})
    governance_freed = report.get("governanceFreedBytes")
    if governance_freed is None:
        governance_freed = governance.get("freedBytes")
    governance_would_free = report.get("governanceWouldFreeBytes")
    if governance_would_free is None:
        governance_would_free = governance.get("wouldFreeBytes")

    def pruned_count(section):
        deleted = section.get("deleted")
        if isinstance(deleted, list):
            return len(deleted)
        return int(deleted or 0)

    approval = report.get("approval")
    if not isinstance(approval, dict):
        approval = {}
    approval_logs = approval.get("logs")
    if not isinstance(approval_logs, dict):
        approval_logs = {}
    approval_worktrees = approval.get("worktrees")
    if not isinstance(approval_worktrees, dict):
        approval_worktrees = {}

    def approval_value(section, key, fallback_key):
        if section:
            try:
                return int(section.get(key) or 0)
            except (TypeError, ValueError):
                return 0
        try:
            return int(report.get(fallback_key) or 0)
        except (TypeError, ValueError):
            return 0

    approval_logs_archived = approval_value(
        approval_logs, "archived", "approvalLogsArchived")
    approval_logs_would = approval_value(
        approval_logs, "wouldArchive", "approvalLogsWouldArchive")
    approval_worktrees_archived = approval_value(
        approval_worktrees, "archived", "approvalWorktreesArchived")
    approval_worktrees_would = approval_value(
        approval_worktrees, "wouldArchive",
        "approvalWorktreesWouldArchive")
    approval_logs_path = str(
        approval_logs.get("archivePath") or
        report.get("approvalLogsArchivePath") or "")
    approval_worktrees_path = str(
        approval_worktrees.get("archivePath") or
        report.get("approvalWorktreesArchivePath") or "")
    worktree_bytes = approval_value(
        approval_worktrees, "bytes", "approvalWorktreesBytes")
    worktree_archive_bytes = approval_value(
        approval_worktrees, "archiveBytes",
        "approvalWorktreesArchiveBytes")
    approval_freed = 0
    if approval_worktrees_path:
        approval_freed = max(0, worktree_bytes - worktree_archive_bytes)
    approval_would_free = 0
    if (approval_worktrees_would > 0 or
            (bool(report.get("dryRun")) and
             bool(approval_worktrees.get("candidates")))):
        approval_would_free = max(0, worktree_bytes)

    return {
        "ok": bool(report.get("ok", not report.get("errors"))),
        "dryRun": bool(report.get("dryRun")),
        "changed": bool(state.get("changed")),
        "bytesBefore": int(report.get("totalBytesBefore") or state.get("bytesBefore") or 0),
        "bytesAfter": int(report.get("totalBytesAfter") or state.get("bytesAfter") or 0),
        "bytesSaved": int(report.get("bytesSaved") or state.get("bytesSaved") or 0),
        "archivedRuns": int(state.get("archivedRuns") or 0),
        "archivedTasks": int(state.get("archivedTasks") or 0),
        "archivedDispatches": int(state.get("archivedDispatches") or 0),
        "archivedMessages": int(state.get("archivedMessages") or 0),
        "keptRuns": int(state.get("keptRuns") or 0),
        "logsRotated": rotated,
        "logsArchived": logs_archived,
        "logsWouldArchive": logs_would_archive,
        "logsArchivedBytes": archived_bytes,
        "logsWouldArchiveBytes": would_archive_bytes,
        "logArchiveBytes": log_archive_bytes,
        "logArchivePath": str(report.get("logArchivePath") or ""),
        "approvalLogsArchived": approval_logs_archived,
        "approvalLogsWouldArchive": approval_logs_would,
        "approvalWorktreesArchived": approval_worktrees_archived,
        "approvalWorktreesWouldArchive": approval_worktrees_would,
        "approvalFreedBytes": approval_freed,
        "approvalWouldFreeBytes": approval_would_free,
        "approvalLogsArchivePath": approval_logs_path,
        "approvalWorktreesArchivePath": approval_worktrees_path,
        "governanceFreedBytes": int(governance_freed or 0),
        "governanceWouldFreeBytes": int(governance_would_free or 0),
        "archivesPruned": pruned_count(archives),
        "archivesWouldPrune": int(archives.get("wouldDelete") or 0),
        "backupsPruned": pruned_count(backups),
        "backupsWouldPrune": int(backups.get("wouldDelete") or 0),
        "bridgeStatesPruned": pruned_count(bridge_states),
        "bridgeStatesWouldPrune": int(bridge_states.get("wouldDelete") or 0),
        "evidencePruned": pruned_count(evidence),
        "evidenceWouldPrune": int(evidence.get("wouldDelete") or 0),
        "databasesVacuumed": int(databases.get("vacuumed") or 0),
        "databaseBytesBefore": int(databases.get("bytesBefore") or 0),
        "databaseBytesAfter": int(databases.get("bytesAfter") or 0),
        "errors": [str(item)[:300] for item in (report.get("errors") or [])][:20],
    }


def _record_snapshot_history(
        state_dir: Any, storage: Any, now: Any = None) -> bool:
    """Append a throttled ``snapshot`` history entry when due.

    Entries are written when history is empty, the last entry is not a
    snapshot, or at least 300 seconds have elapsed since the last snapshot.
    Failures are swallowed so read-only endpoints keep responding.
    """
    try:
        moment = data_governance._coerce_now(now)
    except Exception:
        return False
    try:
        entries = data_governance.load_governance_history(state_dir)
    except Exception:
        entries = []
    if entries:
        last = entries[-1]
        if isinstance(last, dict) and last.get("kind") == "snapshot":
            last_moment = None
            try:
                last_moment = data_governance._coerce_now(last.get("ts"))
            except Exception:
                last_moment = None
            if last_moment is not None:
                try:
                    elapsed = (moment - last_moment).total_seconds()
                except Exception:
                    elapsed = None
                if (elapsed is not None and
                        elapsed < SNAPSHOT_HISTORY_INTERVAL_SECONDS):
                    return False
    entry = data_governance.governance_history_entry(
        storage, "snapshot", ts=moment, freed_bytes=0)
    try:
        data_governance.append_governance_history(state_dir, entry)
    except Exception:
        return False
    return True


def _cleanup_freed_bytes(
        before_storage: Any, after_storage: Any,
        summary: Dict[str, Any]) -> int:
    """Bytes released by this cleanup run.

    The before/after snapshot delta is authoritative, but unrelated growth
    between the two snapshots (WAL flushes, bridge writes) can mask a small
    real release. Fall back to the action-level totals in that case.
    """
    before = int((before_storage or {}).get("totalBytes") or 0) \
        if isinstance(before_storage, dict) else 0
    after = int((after_storage or {}).get("totalBytes") or 0) \
        if isinstance(after_storage, dict) else 0
    snapshot_freed = max(0, before - after)
    action_freed = 0
    for key in ("bytesSaved", "governanceFreedBytes", "approvalFreedBytes"):
        try:
            action_freed += max(0, int((summary or {}).get(key) or 0))
        except (TypeError, ValueError):
            continue
    return max(snapshot_freed, action_freed)


def _record_cleanup_history(
        state_dir: Any, before_storage: Any, now: Any, summary: Dict[str, Any],
) -> bool:
    """Append a ``cleanup`` entry when the just-finished run changed storage."""
    if not isinstance(before_storage, dict):
        return False
    try:
        after_storage = data_governance.storage_snapshot(state_dir, now=now)
    except Exception:
        return False
    changed = (
        int(after_storage.get("totalBytes") or 0) !=
        int(before_storage.get("totalBytes") or 0)
        or int(summary.get("bytesSaved") or 0) != 0
        or int(summary.get("governanceFreedBytes") or 0) != 0
        or int(summary.get("approvalLogsArchived") or 0) != 0
        or int(summary.get("approvalWorktreesArchived") or 0) != 0
        or int(summary.get("logsArchived") or 0) != 0
    )
    if not changed:
        return False
    freed = _cleanup_freed_bytes(before_storage, after_storage, summary)
    entry = data_governance.governance_history_entry(
        after_storage, "cleanup", ts=now, freed_bytes=freed)
    try:
        data_governance.append_governance_history(state_dir, entry)
    except Exception:
        return False
    return True


def run_once(dry_run: bool = False, confirm: bool = False,
             now: Any = None, categories: Optional[Any] = None) -> Dict[str, Any]:
    with _LOCK:
        if not is_configured():
            raise RetentionServiceError("retention service is not configured",
                                        "not_configured", 503)
        if not dry_run and not confirm:
            raise RetentionServiceError(
                "执行归档/轮转需要明确确认（confirm: true）",
                "confirmation_required", 400)
        state_dir = Path(_CONFIG["state_dir"])
        log_dir = Path(_CONFIG["log_dir"])
        policy = effective_policy()
        getter = _CONFIG.get("orchestration_getter")
        orchestration = getter() if callable(getter) else None
        lock = getattr(orchestration, "lock", None) if orchestration is not None else None
        before_storage = None
        if not dry_run:
            try:
                before_storage = data_governance.storage_snapshot(
                    state_dir, now=now)
            except Exception:
                before_storage = None
        if lock is not None:
            lock.acquire()
        try:
            report = retention.apply_retention(
                state_dir, log_dir, policy=policy, now=now,
                dry_run=bool(dry_run), categories=categories)
            if (not dry_run and orchestration is not None and
                    isinstance(report.get("state"), dict) and
                    report["state"].get("changed")):
                loader = getattr(orchestration, "_load", None)
                if callable(loader):
                    try:
                        orchestration.data = loader()
                        if hasattr(orchestration, "_save_version"):
                            orchestration._save_version += 1
                    except Exception as exc:
                        report.setdefault("errors", []).append(
                            "orchestration reload failed: " + str(exc)[:200])
        finally:
            if lock is not None:
                lock.release()
        summary = _summary_report(report)
        now_text = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        _STATE["lastRunAt"] = now_text
        _STATE["lastReport"] = summary
        _STATE["lastError"] = "; ".join(summary.get("errors") or [])[:400]
        if not dry_run:
            _record_cleanup_history(state_dir, before_storage, now, summary)
        return summary


def _dir_stats(path: Path, suffix: str = "") -> Dict[str, int]:
    count = 0
    total = 0
    try:
        if path.is_dir():
            for item in path.iterdir():
                if not item.is_file() or item.is_symlink():
                    continue
                if suffix and not item.name.endswith(suffix):
                    continue
                try:
                    total += item.stat().st_size
                    count += 1
                except OSError:
                    continue
    except OSError:
        pass
    return {"count": count, "bytes": total}


def status_payload() -> Dict[str, Any]:
    with _LOCK:
        if not is_configured():
            return {"configured": False, "enabled": False}
        state_dir = Path(_CONFIG["state_dir"])
        log_dir = Path(_CONFIG["log_dir"])
        state_file = state_dir / "orchestration.json"
        state_bytes = 0
        try:
            if state_file.is_file():
                state_bytes = state_file.stat().st_size
        except OSError:
            state_bytes = 0
        logs = _dir_stats(log_dir, ".log")
        archive = _dir_stats(state_dir / "archive", ".json")
        last_report = (
            _STATE["lastReport"] if isinstance(_STATE["lastReport"], dict)
            else {})
        return {
            "configured": True,
            "enabled": bool(_CONFIG.get("enabled")),
            "dryRun": bool(_CONFIG.get("dry_run")),
            "intervalSeconds": float(_CONFIG.get("interval") or 0),
            "initialDelaySeconds": float(_CONFIG.get("initial_delay") or 0),
            "policy": effective_policy(),
            "stateBytes": state_bytes,
            "logBytes": logs["bytes"],
            "logFileCount": logs["count"],
            "archiveBytes": archive["bytes"],
            "archiveFileCount": archive["count"],
            "logArchiveBytes": int(last_report.get("logArchiveBytes") or 0),
            "logArchivePath": str(last_report.get("logArchivePath") or ""),
            "lastRunAt": _STATE["lastRunAt"],
            "lastReport": _STATE["lastReport"],
            "lastError": _STATE["lastError"],
            "threadAlive": bool(_THREAD is not None and _THREAD.is_alive()),
        }


def _loop(initial_delay: float, interval: float, dry_run: bool) -> None:
    if initial_delay > 0:
        time.sleep(initial_delay)
    while True:
        try:
            run_once(dry_run=dry_run, confirm=not dry_run)
        except Exception as exc:
            with _LOCK:
                _STATE["lastError"] = str(exc)[:300]
        time.sleep(interval)


def start_background() -> bool:
    global _THREAD
    with _LOCK:
        if not is_configured() or not _CONFIG.get("enabled"):
            return False
        if _THREAD is not None and _THREAD.is_alive():
            return False
        dry_run = bool(_CONFIG.get("dry_run"))
        thread = threading.Thread(
            target=_loop,
            args=(float(_CONFIG.get("initial_delay") or 0),
                  float(_CONFIG.get("interval") or DEFAULT_INTERVAL_SECONDS),
                  dry_run),
            name="ao-retention",
            daemon=True,
        )
        _THREAD = thread
        thread.start()
        return True


def handle_http(handler: Any, method: str, path: str,
                now: Any = None) -> None:
    def send(payload: Dict[str, Any], status: int = 200) -> None:
        handler.send_json(payload, status)

    if not getattr(handler, "browser", False):
        send({"error": "browser session required", "code": "unauthorized"}, 401)
        return
    try:
        if method == "GET" and path in ("/data/retention", "/retention"):
            send({"ok": True, "retention": status_payload()})
            return
        if method == "GET" and path in (
                "/data/retention/storage", "/retention/storage"):
            if not is_configured():
                raise RetentionServiceError(
                    "retention service is not configured",
                    "not_configured", 503)
            with _LOCK:
                state_dir = Path(_CONFIG["state_dir"])
            storage = data_governance.storage_snapshot(state_dir, now=now)
            try:
                _record_snapshot_history(state_dir, storage, now=now)
            except Exception:
                pass
            try:
                history = data_governance.governance_history(
                    state_dir, limit=SNAPSHOT_HISTORY_LIMIT)
            except Exception:
                history = []
            send({"ok": True, "storage": storage, "history": history})
            return
        if method == "GET" and path in (
                "/data/retention/settings", "/retention/settings"):
            send({"ok": True, "settings": retention_settings_payload()})
            return
        if method == "POST" and path in (
                "/data/retention/settings", "/retention/settings"):
            try:
                body = handler.read_json()
            except Exception:
                raise RetentionServiceError(
                    "请求体不是有效的 JSON", "bad_request", 400)
            if not isinstance(body, dict):
                raise RetentionServiceError(
                    "request body must be an object with overrides",
                    "invalid_settings", 400)
            if "overrides" not in body or not isinstance(
                    body.get("overrides"), dict):
                raise RetentionServiceError(
                    "overrides must be an object", "invalid_settings", 400)
            state_dir = _require_state_dir()
            save_retention_settings(state_dir, body.get("overrides"))
            send({"ok": True, "settings": retention_settings_payload()})
            return
        if method == "POST" and path in ("/data/retention/run", "/retention/run"):
            try:
                body = handler.read_json()
            except Exception:
                raise RetentionServiceError("请求体不是有效的 JSON", "bad_request", 400)
            body = body if isinstance(body, dict) else {}
            dry = bool(body.get("dryRun")) or bool(_CONFIG.get("dry_run"))
            raw_categories = body.get("categories")
            if (isinstance(raw_categories, list) and
                    all(isinstance(item, str) for item in raw_categories)):
                categories = list(raw_categories)
            else:
                categories = None
            summary = run_once(
                dry_run=dry, confirm=body.get("confirm") is True,
                categories=categories)
            send({"ok": True, "report": summary})
            return
        send({"error": "not found", "code": "not_found"}, 404)
    except RetentionServiceError as exc:
        send({"error": str(exc), "code": exc.code}, exc.status)
    except Exception as exc:
        send({"error": "retention operation failed: " + str(exc)[:200],
              "code": "retention_failed"}, 500)
