#!/usr/bin/env python3
"""Storage snapshot and conservative data-governance actions for Agent Office.

The module is intentionally stdlib-only and independent from bridge.py.  It
reports how local state disk is distributed and can prune old archives,
backups and temporary bridge-state snapshots, plus VACUUM SQLite databases.
All destructive rules are conservative (count and age must both allow a
deletion) and dry runs never touch the filesystem.
"""
from __future__ import annotations

import datetime
import json
import os
import shutil
import sqlite3
import tempfile
from pathlib import Path

GOVERNANCE_DEFAULTS = {
    "archiveKeepCount": 20,
    "archiveMaxAgeDays": 60,
    "backupKeepUpdater": 1,
    "backupKeepOthers": 3,
    "backupMaxAgeDays": 14,
    "bridgeStateMaxAgeDays": 7,
    "evidenceKeepDays": 14,
    "approvalLogArchiveDays": 7,
    "approvalWorktreeArchiveDays": 14,
    "vacuumDatabases": True,
}

GOVERNANCE_HISTORY_FILENAME = "data-governance-history.json"
GOVERNANCE_HISTORY_VERSION = 1
GOVERNANCE_HISTORY_LIMIT = 90

ACTIONABLE_CATEGORIES = (
    "archives", "backups", "bridgeState", "evidence", "databases")

_TYPE_MASK = 0o170000
_TYPE_DIR = 0o040000
_TYPE_REG = 0o100000
_TYPE_LNK = 0o120000

_CATEGORY_SPECS = (
    ("worktrees", "工作树", False,
     "工作树由既有清理流程管理：在工作树看板 → 清理旧工作树 预览并释放"),
    ("logs", "运行日志", True, "归档 / 轮转旧日志"),
    ("archives", "归档包", True, "清理超出保留个数且超龄的归档"),
    ("backups", "备份", True, "清理超龄且非最新的备份"),
    ("sessions", "会话记录", False,
     "已结束会话保留用于恢复与审计，暂不自动删除"),
    ("uploads", "上传", False, ""),
    ("deliveries", "交付物", False, ""),
    ("orchestration", "编排状态", True, "按保留策略归档 / 裁剪"),
    ("databases", "数据库", True, "清理后 VACUUM 回收空闲页"),
    ("evidence", "运行证据", True,
     "清理超期终态运行（done / failed）的 diff / 输出证据（保留待审批运行）"),
    ("bridgeState", "桥临时状态", True, "清理过期临时状态快照"),
    ("permissions", "权限审计", False, "哈希审计链只增不删"),
    ("other", "其它", False, ""),
)


class GovernanceError(RuntimeError):
    """Readable operational error raised by governance primitives."""

    def __init__(self, message: str, code: str = "governance_error"):
        super().__init__(str(message))
        self.code = str(code or "governance_error")


def _coerce_now(now=None):
    if now is None:
        return datetime.datetime.now(datetime.timezone.utc).replace(
            microsecond=0)
    if isinstance(now, bool):
        raise ValueError("now must be an ISO timestamp or Unix epoch")
    if isinstance(now, (int, float)):
        try:
            return datetime.datetime.fromtimestamp(
                float(now), datetime.timezone.utc).replace(microsecond=0)
        except (OSError, OverflowError, ValueError):
            raise ValueError("now is outside the supported timestamp range")
    if isinstance(now, datetime.datetime):
        value = now
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.timezone.utc)
        return value.astimezone(datetime.timezone.utc).replace(microsecond=0)
    if isinstance(now, str):
        raw = now.strip()
        if not raw:
            raise ValueError("now must not be empty")
        try:
            if raw.replace(".", "", 1).isdigit():
                return datetime.datetime.fromtimestamp(
                    float(raw), datetime.timezone.utc).replace(microsecond=0)
            parsed = datetime.datetime.fromisoformat(
                raw[:-1] + "+00:00" if raw.endswith("Z") else raw)
        except (OSError, OverflowError, ValueError):
            raise ValueError("now must be an ISO timestamp or Unix epoch")
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        return parsed.astimezone(datetime.timezone.utc).replace(microsecond=0)
    raise ValueError("now must be an ISO timestamp or Unix epoch")


def _iso_utc(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _state_path(state_dir):
    return Path(os.fsdecode(state_dir)).expanduser()


def _lstat(path):
    try:
        return os.lstat(str(path))
    except OSError:
        return None


def _kind(info):
    if info is None:
        return 0
    return info.st_mode & _TYPE_MASK


def _is_dir(info):
    return _kind(info) == _TYPE_DIR


def _is_file(info):
    return _kind(info) == _TYPE_REG


def _is_link(info):
    return _kind(info) == _TYPE_LNK


def _child_dir(parent, name):
    child = parent / name
    if not _is_dir(_lstat(child)):
        return None
    return child


def _list_names(path):
    try:
        return sorted(os.listdir(str(path)))
    except OSError:
        return []


def _scan_tree(path):
    info = _lstat(path)
    if info is None:
        return 0, 0
    kind = _kind(info)
    if kind == _TYPE_LNK:
        return 0, 0
    if kind == _TYPE_REG:
        return int(info.st_size), 1
    if kind != _TYPE_DIR:
        return 0, 0
    total_bytes = 0
    total_files = 0
    for name in _list_names(path):
        child_bytes, child_files = _scan_tree(path / name)
        total_bytes += child_bytes
        total_files += child_files
    return total_bytes, total_files


def _entry_count(path):
    count = 0
    for name in _list_names(path):
        info = _lstat(path / name)
        if info is None or _is_link(info):
            continue
        count += 1
    return count


def _single_file_stats(path):
    info = _lstat(path)
    if not _is_file(info):
        return 0, 0, 0
    return int(info.st_size), 1, 1


def _bridge_state_name(name):
    return (
        name.startswith(".bridge-state-") and name.endswith(".json")
    )


def _permission_name(name):
    if name == "agent-context-settings.json":
        return True
    return name.startswith("agent-permissions") and name.endswith(".json")


def _evidence_stats(root):
    """Return (bytes, rows) for run_evidence in ``agent-office.db``.

    Missing databases, missing tables and unreadable/corrupt files all
    contribute zero; this helper never raises.
    """
    db_path = root / "agent-office.db"
    if not _is_file(_lstat(db_path)):
        return 0, 0
    connection = None
    try:
        connection = sqlite3.connect(str(db_path), timeout=15)
        row = connection.execute(
            "SELECT COALESCE(SUM("
            "LENGTH(CAST(content AS BLOB)) + "
            "LENGTH(COALESCE(binary, X''))), 0), COUNT(*) "
            "FROM run_evidence").fetchone()
    except Exception:
        return 0, 0
    finally:
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass
    try:
        return int(row[0] or 0), int(row[1] or 0)
    except (IndexError, TypeError, ValueError):
        return 0, 0


def _category(key, label, actionable, hint):
    return {
        "key": key,
        "label": label,
        "bytes": 0,
        "files": 0,
        "count": 0,
        "actionable": bool(actionable),
        "hint": hint,
    }


def storage_snapshot(state_dir, now=None):
    """Return a read-only breakdown of disk usage inside ``state_dir``.

    Symlinks are never followed and missing or unreadable paths contribute 0.
    """
    moment = _coerce_now(now)
    root = _state_path(state_dir)
    stats = {}

    def set_stats(key, total_bytes, total_files, count):
        stats[key] = {
            "bytes": int(total_bytes),
            "files": int(total_files),
            "count": int(count),
        }

    # worktrees: recursive bytes/files, count = immediate real subdirectories.
    worktrees_dir = None
    code_dir = _child_dir(root, "code")
    if code_dir is not None:
        worktrees_dir = _child_dir(code_dir, "worktrees")
    if worktrees_dir is not None:
        wt_bytes, wt_files = _scan_tree(worktrees_dir)
        wt_count = 0
        for name in _list_names(worktrees_dir):
            if _is_dir(_lstat(worktrees_dir / name)):
                wt_count += 1
        set_stats("worktrees", wt_bytes, wt_files, wt_count)
    else:
        set_stats("worktrees", 0, 0, 0)

    logs_dir = _child_dir(code_dir, "logs") if code_dir is not None else None
    logs_bytes, logs_files = _scan_tree(logs_dir) if logs_dir else (0, 0)
    set_stats(
        "logs", logs_bytes, logs_files,
        _entry_count(logs_dir) if logs_dir else 0)

    for key, dir_name in (
            ("archives", "archive"),
            ("backups", "backups"),
            ("sessions", "agent-sessions"),
            ("uploads", "uploads"),
            ("deliveries", "deliveries")):
        directory = _child_dir(root, dir_name)
        if directory is None:
            set_stats(key, 0, 0, 0)
            continue
        total_bytes, total_files = _scan_tree(directory)
        set_stats(key, total_bytes, total_files, _entry_count(directory))

    orchestration_bytes, orchestration_files, orchestration_count = (
        _single_file_stats(root / "orchestration.json"))
    set_stats(
        "orchestration", orchestration_bytes, orchestration_files,
        orchestration_count)

    # Top-level children: collect once so the categories partition the state.
    top_infos = {}
    top_regular = {}
    for name in _list_names(root):
        info = _lstat(root / name)
        if info is None or _is_link(info):
            continue
        top_infos[name] = info
        if _is_file(info):
            top_regular[name] = info

    db_names = sorted(
        name for name in top_regular if name.endswith(".db"))
    db_bytes = 0
    db_files = 0
    db_consumed = set()
    for name in db_names:
        info = top_regular[name]
        db_bytes += int(info.st_size)
        db_files += 1
        db_consumed.add(name)
        for suffix in ("-wal", "-shm"):
            sidecar = name + suffix
            side_info = top_regular.get(sidecar)
            if side_info is not None:
                db_bytes += int(side_info.st_size)
                db_files += 1
                db_consumed.add(sidecar)
    set_stats("databases", db_bytes, db_files, len(db_names))

    # run_evidence rows live inside agent-office.db (already counted under
    # databases); report them for visibility without double-counting totals.
    evidence_bytes, evidence_rows = _evidence_stats(root)
    set_stats("evidence", evidence_bytes, evidence_rows, evidence_rows)

    bridge_bytes = 0
    bridge_files = 0
    bridge_consumed = set()
    for name, info in top_regular.items():
        if not _bridge_state_name(name):
            continue
        bridge_bytes += int(info.st_size)
        bridge_files += 1
        bridge_consumed.add(name)
    set_stats("bridgeState", bridge_bytes, bridge_files, bridge_files)

    perm_bytes = 0
    perm_files = 0
    perm_consumed = set()
    for name, info in top_regular.items():
        if not _permission_name(name):
            continue
        perm_bytes += int(info.st_size)
        perm_files += 1
        perm_consumed.add(name)
    set_stats("permissions", perm_bytes, perm_files, perm_files)

    # "other": everything under state_dir not claimed by the categories above.
    other_bytes = 0
    other_files = 0
    other_count = 0
    reserved_top = {"orchestration.json"}
    if code_dir is not None:
        reserved_top.add("code")
    for dir_name in (
            "archive", "backups", "agent-sessions", "uploads",
            "deliveries"):
        if _child_dir(root, dir_name) is not None:
            reserved_top.add(dir_name)
    reserved_top.update(db_consumed)
    reserved_top.update(bridge_consumed)
    reserved_top.update(perm_consumed)
    for name, info in top_infos.items():
        if name in reserved_top:
            continue
        if _is_dir(info):
            c_bytes, c_files = _scan_tree(root / name)
        elif _is_file(info):
            c_bytes, c_files = int(info.st_size), 1
        else:
            continue
        other_bytes += c_bytes
        other_files += c_files
        other_count += 1
    if code_dir is not None:
        for name in _list_names(code_dir):
            if name in ("worktrees", "logs"):
                continue
            child = code_dir / name
            info = _lstat(child)
            if info is None or _is_link(info):
                continue
            c_bytes, c_files = _scan_tree(child)
            other_bytes += c_bytes
            other_files += c_files
            other_count += 1
    set_stats("other", other_bytes, other_files, other_count)

    categories = []
    total_bytes = 0
    total_files = 0
    for key, label, actionable, hint in _CATEGORY_SPECS:
        entry = _category(key, label, actionable, hint)
        values = stats.get(key) or {"bytes": 0, "files": 0, "count": 0}
        entry["bytes"] = int(values["bytes"])
        entry["files"] = int(values["files"])
        entry["count"] = int(values["count"])
        categories.append(entry)
        if key != "evidence":
            total_bytes += entry["bytes"]
            total_files += entry["files"]
    return {
        "generatedAt": _iso_utc(moment),
        "totalBytes": total_bytes,
        "totalFiles": total_files,
        "categories": categories,
    }


def _coerce_bool(value):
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


def _bounded(value, default, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    if value < minimum:
        return minimum
    if value > maximum:
        return maximum
    return value


_POLICY_RANGES = {
    "archiveKeepCount": (1, 500),
    "archiveMaxAgeDays": (1, 3650),
    "backupKeepUpdater": (1, 10),
    "backupKeepOthers": (0, 50),
    "backupMaxAgeDays": (1, 3650),
    "bridgeStateMaxAgeDays": (1, 365),
    "evidenceKeepDays": (1, 3650),
    "approvalLogArchiveDays": (0, 365),
    "approvalWorktreeArchiveDays": (0, 365),
}


def _resolve_policy(policy):
    resolved = dict(GOVERNANCE_DEFAULTS)
    if policy is None:
        return resolved
    if not hasattr(policy, "get"):
        raise GovernanceError("policy must be a mapping", "invalid_policy")
    for key, (minimum, maximum) in _POLICY_RANGES.items():
        if key in policy:
            resolved[key] = _bounded(
                policy.get(key), GOVERNANCE_DEFAULTS[key], minimum, maximum)
    if "vacuumDatabases" in policy:
        resolved["vacuumDatabases"] = _coerce_bool(
            policy.get("vacuumDatabases"))
    return resolved


def _normalize_categories(categories):
    if categories is None:
        return list(ACTIONABLE_CATEGORIES)
    if isinstance(categories, str):
        requested = [categories]
    elif isinstance(categories, (list, tuple, set)):
        requested = [item for item in categories if isinstance(item, str)]
    else:
        requested = []
    if not requested:
        return list(ACTIONABLE_CATEGORIES)
    wanted = set(requested)
    return [key for key in ACTIONABLE_CATEGORIES if key in wanted]


def _empty_delete_report():
    return {
        "candidates": [],
        "wouldDelete": 0,
        "deleted": [],
        "bytes": 0,
        "errors": [],
    }


def _empty_database_report():
    return {
        "candidates": [],
        "vacuumed": 0,
        "skipped": 0,
        "bytesBefore": 0,
        "bytesAfter": 0,
        "errors": [],
    }


def _empty_evidence_report():
    return {
        "candidates": 0,
        "wouldDelete": 0,
        "deleted": 0,
        "bytes": 0,
        "errors": [],
    }


def _safe_error(exc):
    text = str(exc).strip()
    return text or exc.__class__.__name__


def _execute_delete(report, items, dry_run):
    """Fill candidates/bytes and perform deletions unless ``dry_run``.

    ``items`` is a list of ``(name, path, size, is_dir)`` tuples.  Returns the
    number of bytes actually freed.
    """
    ordered = sorted(items, key=lambda item: item[0])
    report["candidates"] = [item[0] for item in ordered]
    report["bytes"] = sum(int(item[2]) for item in ordered)
    if dry_run:
        report["wouldDelete"] = len(ordered)
        report["deleted"] = []
        return 0
    report["wouldDelete"] = 0
    freed = 0
    for name, path, size, is_dir in ordered:
        try:
            if is_dir:
                shutil.rmtree(str(path))
            else:
                os.unlink(str(path))
        except OSError as exc:
            report["errors"].append(
                "unable to delete %s: %s" % (name, _safe_error(exc)))
            continue
        report["deleted"].append(name)
        freed += int(size)
    return freed


def _apply_archives(root, policy, moment, dry_run):
    report = _empty_delete_report()
    archive_dir = _child_dir(root, "archive")
    if archive_dir is None:
        return report, 0
    cutoff = moment.timestamp() - float(policy["archiveMaxAgeDays"]) * 86400.0
    keep_count = int(policy["archiveKeepCount"])
    groups = {}
    for name in _list_names(archive_dir):
        child = archive_dir / name
        info = _lstat(child)
        if not _is_file(info):
            continue
        prefix = name.split("-", 1)[0]
        groups.setdefault(prefix, []).append((
            name, child, float(info.st_mtime), int(info.st_size)))
    candidates = []
    for items in groups.values():
        items.sort(key=lambda item: (-item[2], item[0]))
        for index, (name, path, mtime, size) in enumerate(items):
            if index >= keep_count and mtime < cutoff:
                candidates.append((name, path, size, False))
    freed = _execute_delete(report, candidates, dry_run)
    return report, freed


def _backup_is_updater(path):
    meta = _lstat(path / "meta.json")
    return _is_file(meta)


def _apply_backups(root, policy, moment, dry_run):
    report = _empty_delete_report()
    backups_dir = _child_dir(root, "backups")
    if backups_dir is None:
        return report, 0
    cutoff = moment.timestamp() - float(policy["backupMaxAgeDays"]) * 86400.0
    keep_updater = int(policy["backupKeepUpdater"])
    keep_others = int(policy["backupKeepOthers"])
    updaters = []
    others = []
    for name in _list_names(backups_dir):
        child = backups_dir / name
        info = _lstat(child)
        if info is None or _is_link(info):
            continue
        kind = _kind(info)
        if kind == _TYPE_DIR:
            size, _files = _scan_tree(child)
            entry = (
                name, child, float(info.st_mtime), int(size), True)
            if _backup_is_updater(child):
                updaters.append(entry)
            else:
                others.append(entry)
        elif kind == _TYPE_REG:
            others.append((
                name, child, float(info.st_mtime),
                int(info.st_size), False))
    updaters.sort(key=lambda item: (-item[2], item[0]))
    others.sort(key=lambda item: (-item[2], item[0]))
    candidates = []
    for index, (name, path, mtime, size, is_dir) in enumerate(updaters):
        if index >= keep_updater and mtime < cutoff:
            candidates.append((name, path, size, is_dir))
    for index, (name, path, mtime, size, is_dir) in enumerate(others):
        if index >= keep_others and mtime < cutoff:
            candidates.append((name, path, size, is_dir))
    freed = _execute_delete(report, candidates, dry_run)
    return report, freed


def _apply_bridge_states(root, policy, moment, dry_run):
    report = _empty_delete_report()
    if not _is_dir(_lstat(root)):
        return report, 0
    cutoff = (
        moment.timestamp() -
        float(policy["bridgeStateMaxAgeDays"]) * 86400.0)
    candidates = []
    for name in _list_names(root):
        if not _bridge_state_name(name):
            continue
        child = root / name
        info = _lstat(child)
        if not _is_file(info):
            continue
        if float(info.st_mtime) < cutoff:
            candidates.append((name, child, int(info.st_size), False))
    freed = _execute_delete(report, candidates, dry_run)
    return report, freed


def _apply_evidence(root, policy, moment, dry_run):
    report = _empty_evidence_report()
    db_path = root / "agent-office.db"
    if not _is_file(_lstat(db_path)):
        return report, 0
    days = _bounded(
        policy.get("evidenceKeepDays"),
        GOVERNANCE_DEFAULTS["evidenceKeepDays"],
        1, 3650)
    cutoff = _iso_utc(
        moment - datetime.timedelta(seconds=float(days) * 86400.0))
    connection = None
    try:
        connection = sqlite3.connect(str(db_path), timeout=15)
        table_rows = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' "
            "AND name IN ('run_evidence', 'runs')").fetchall()
        tables = {str(row[0]) for row in table_rows}
        if "run_evidence" not in tables:
            return report, 0
        size_sql = (
            "COALESCE(LENGTH(CAST(e.content AS BLOB)) + "
            "LENGTH(COALESCE(e.binary, X'')), 0)")
        if "runs" in tables:
            rows = connection.execute(
                "SELECT e.id, " + size_sql + " FROM run_evidence e "
                "LEFT JOIN runs r ON r.id = e.run_id "
                "WHERE (r.status IN ('done', 'failed') OR r.id IS NULL) "
                "AND e.created_at < ? ORDER BY e.id",
                (cutoff,)).fetchall()
        else:
            rows = connection.execute(
                "SELECT e.id, " + size_sql + " FROM run_evidence e "
                "WHERE e.created_at < ? ORDER BY e.id",
                (cutoff,)).fetchall()
        ids = [str(row[0]) for row in rows]
        total_bytes = sum(int(row[1] or 0) for row in rows)
        report["candidates"] = len(ids)
        report["bytes"] = int(total_bytes)
        if dry_run:
            report["wouldDelete"] = len(ids)
            report["deleted"] = 0
            return report, 0
        report["wouldDelete"] = 0
        if not ids:
            report["deleted"] = 0
            return report, 0
        deleted = 0
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            placeholders = ",".join("?" for _ in chunk)
            cursor = connection.execute(
                "DELETE FROM run_evidence WHERE id IN (%s)" % placeholders,
                chunk)
            if cursor.rowcount and cursor.rowcount > 0:
                deleted += int(cursor.rowcount)
            else:
                deleted += len(chunk)
        connection.commit()
        report["deleted"] = deleted
        return report, int(total_bytes)
    except Exception as exc:
        if connection is not None:
            try:
                connection.rollback()
            except Exception:
                pass
        report["errors"].append(
            "unable to clean run_evidence: %s" % _safe_error(exc))
        report["wouldDelete"] = 0
        report["deleted"] = 0
        return report, 0
    finally:
        if connection is not None:
            try:
                connection.close()
            except Exception:
                pass


def _apply_databases(root, policy, dry_run):
    report = _empty_database_report()
    if not _is_dir(_lstat(root)):
        return report, 0
    dbs = []
    for name in _list_names(root):
        if not name.endswith(".db"):
            continue
        path = root / name
        info = _lstat(path)
        if not _is_file(info):
            continue
        dbs.append((name, path, int(info.st_size)))
    report["candidates"] = [item[0] for item in dbs]
    bytes_before = sum(item[2] for item in dbs)
    report["bytesBefore"] = bytes_before
    if dry_run:
        report["bytesAfter"] = bytes_before
        return report, 0
    if not policy["vacuumDatabases"]:
        report["skipped"] = len(dbs)
        report["bytesAfter"] = bytes_before
        return report, 0
    bytes_after = 0
    for name, path, before in dbs:
        try:
            connection = sqlite3.connect(str(path), timeout=5)
            try:
                connection.execute("VACUUM")
            finally:
                connection.close()
        except Exception as exc:
            report["errors"].append(
                "unable to vacuum %s: %s" % (name, _safe_error(exc)))
            report["skipped"] += 1
            after_info = _lstat(path)
            if _is_file(after_info):
                bytes_after += int(after_info.st_size)
            else:
                bytes_after += int(before)
            continue
        after_info = _lstat(path)
        after = int(after_info.st_size) if _is_file(after_info) else 0
        report["vacuumed"] += 1
        bytes_after += after
    report["bytesAfter"] = bytes_after
    reclaimed = max(0, bytes_before - bytes_after)
    return report, reclaimed


def apply_governance(
        state_dir, policy, now=None, dry_run=False, categories=None):
    """Apply conservative cleanup actions and return a structured report.

    ``categories`` restricts which actions run; ``None`` or an empty sequence
    runs all actionable categories (``archives``, ``backups``,
    ``bridgeState``, ``evidence``, ``databases``).  Errors in one step are
    captured and the remaining steps continue.  ``dry_run`` never deletes or
    vacuums.
    """
    moment = _coerce_now(now)
    resolved = _resolve_policy(policy)
    selected = _normalize_categories(categories)
    selected_set = set(selected)
    root = _state_path(state_dir)

    reports = {
        "archives": _empty_delete_report(),
        "backups": _empty_delete_report(),
        "bridgeStates": _empty_delete_report(),
        "evidence": _empty_evidence_report(),
        "databases": _empty_database_report(),
    }
    freed_by_section = {
        "archives": 0,
        "backups": 0,
        "bridgeStates": 0,
        "evidence": 0,
        "databases": 0,
    }

    def run_section(category, report_key, func):
        if category not in selected_set:
            return
        try:
            section, freed = func()
            reports[report_key] = section
            freed_by_section[report_key] = int(freed or 0)
        except Exception as exc:
            if report_key == "databases":
                section = _empty_database_report()
            elif report_key == "evidence":
                section = _empty_evidence_report()
            else:
                section = _empty_delete_report()
            section["errors"].append(
                "%s governance failed: %s" % (
                    category, _safe_error(exc)))
            reports[report_key] = section
            freed_by_section[report_key] = 0

    run_section(
        "archives", "archives",
        lambda: _apply_archives(root, resolved, moment, bool(dry_run)))
    run_section(
        "backups", "backups",
        lambda: _apply_backups(root, resolved, moment, bool(dry_run)))
    run_section(
        "bridgeState", "bridgeStates",
        lambda: _apply_bridge_states(root, resolved, moment, bool(dry_run)))
    run_section(
        "evidence", "evidence",
        lambda: _apply_evidence(root, resolved, moment, bool(dry_run)))
    run_section(
        "databases", "databases",
        lambda: _apply_databases(root, resolved, bool(dry_run)))

    errors = []
    for report_key in (
            "archives", "backups", "bridgeStates", "evidence", "databases"):
        for message in reports[report_key].get("errors") or []:
            errors.append(str(message))
    would_free = (
        int(reports["archives"].get("bytes") or 0) +
        int(reports["backups"].get("bytes") or 0) +
        int(reports["bridgeStates"].get("bytes") or 0) +
        int(reports["evidence"].get("bytes") or 0)
    )
    if dry_run:
        freed = 0
    else:
        freed = sum(int(value or 0) for value in freed_by_section.values())
    return {
        "ok": not errors,
        "dryRun": bool(dry_run),
        "categories": selected,
        "archives": reports["archives"],
        "backups": reports["backups"],
        "bridgeStates": reports["bridgeStates"],
        "evidence": reports["evidence"],
        "databases": reports["databases"],
        "freedBytes": int(freed),
        "wouldFreeBytes": int(would_free),
        "errors": errors,
    }


# --------------------------------------------------------------------------- #
# Governance history (bounded trend log for the governance panel)
# --------------------------------------------------------------------------- #

def _governance_history_path(state_dir):
    return _state_path(state_dir) / GOVERNANCE_HISTORY_FILENAME


def _atomic_write_private_file(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent),
        prefix="." + path.name + ".",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    fd_open = True
    try:
        os.fchmod(fd, 0o600)
        handle = os.fdopen(fd, "wb")
        fd_open = False
        with handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(tmp_path), str(path))
        tmp_path = None
        try:
            os.chmod(str(path), 0o600)
        except OSError:
            pass
    except Exception:
        if fd_open:
            try:
                os.close(fd)
            except OSError:
                pass
        if tmp_path is not None and os.path.lexists(str(tmp_path)):
            try:
                os.unlink(str(tmp_path))
            except OSError:
                pass
        raise


def storage_category_bytes(storage):
    """Return ``{category_key: bytes}`` for a storage snapshot mapping."""
    out = {}
    if not isinstance(storage, dict):
        return out
    for item in storage.get("categories") or []:
        if not isinstance(item, dict):
            continue
        key = item.get("key")
        if not isinstance(key, str) or not key:
            continue
        try:
            out[key] = int(item.get("bytes") or 0)
        except (TypeError, ValueError):
            out[key] = 0
    return out


def governance_history_entry(storage, kind, ts=None, freed_bytes=0):
    """Build one normalized history entry from a storage snapshot."""
    moment = _coerce_now(ts)
    data = storage if isinstance(storage, dict) else {}
    try:
        total_bytes = int(data.get("totalBytes") or 0)
    except (TypeError, ValueError):
        total_bytes = 0
    try:
        total_files = int(data.get("totalFiles") or 0)
    except (TypeError, ValueError):
        total_files = 0
    try:
        freed = max(0, int(freed_bytes or 0))
    except (TypeError, ValueError):
        freed = 0
    return {
        "ts": _iso_utc(moment),
        "kind": str(kind or "snapshot"),
        "totalBytes": total_bytes,
        "totalFiles": total_files,
        "freedBytes": freed,
        "categories": storage_category_bytes(data),
    }


def _history_sort_timestamp(entry):
    if not isinstance(entry, dict):
        return 0.0
    ts = entry.get("ts")
    if not isinstance(ts, str) or not ts.strip():
        return 0.0
    try:
        return _coerce_now(ts).timestamp()
    except (ValueError, OSError, OverflowError):
        return 0.0


def load_governance_history(state_dir):
    """Load history entries; missing/corrupt/invalid files yield ``[]``."""
    path = _governance_history_path(state_dir)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return []
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(data, dict):
        return []
    version = data.get("version")
    if version is not None and (
            isinstance(version, bool) or
            version != GOVERNANCE_HISTORY_VERSION):
        return []
    entries = data.get("entries")
    if not isinstance(entries, list):
        return []
    cleaned = [dict(item) for item in entries if isinstance(item, dict)]
    if len(cleaned) > GOVERNANCE_HISTORY_LIMIT:
        cleaned = cleaned[-GOVERNANCE_HISTORY_LIMIT:]
    return cleaned


def append_governance_history(state_dir, entry):
    """Append one entry, trim to the last 90 and atomically write mode 0600."""
    if not isinstance(entry, dict):
        raise GovernanceError(
            "governance history entry must be an object",
            "invalid_history_entry")
    entries = load_governance_history(state_dir)
    entries.append(dict(entry))
    if len(entries) > GOVERNANCE_HISTORY_LIMIT:
        entries = entries[-GOVERNANCE_HISTORY_LIMIT:]
    payload = {
        "version": GOVERNANCE_HISTORY_VERSION,
        "entries": entries,
    }
    raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    path = _governance_history_path(state_dir)
    try:
        _atomic_write_private_file(path, raw)
    except GovernanceError:
        raise
    except Exception as exc:
        if isinstance(exc, OSError):
            detail = (exc.strerror or str(exc).strip() or
                      exc.__class__.__name__)
        else:
            detail = str(exc).strip() or exc.__class__.__name__
        raise GovernanceError(
            "unable to write governance history: %s" % detail,
            "history_write_failed")
    return entries


def governance_history(state_dir, limit=30):
    """Return up to ``limit`` most recent entries ordered oldest first."""
    entries = load_governance_history(state_dir)
    if not entries:
        return []
    ordered = sorted(entries, key=_history_sort_timestamp)
    if limit is None:
        return ordered
    if isinstance(limit, bool):
        count = 30
    else:
        try:
            count = int(limit)
        except (TypeError, ValueError):
            count = 30
    if count <= 0:
        return []
    return ordered[-count:]
